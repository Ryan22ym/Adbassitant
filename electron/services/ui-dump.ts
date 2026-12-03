import { runAdb, ensureDevice, log } from './adb';
import { parseUiDump, type UiDump } from '../../shared/ui-dump';

/**
 * 控件树抓取（v1.1.29）
 *
 * `uiautomator dump` 会把当前窗口的控件树写到设备上的一个 XML 文件里，
 * 再 `cat` 回来解析。没有任何侵入性（不装 App、不需要 root）。
 *
 * 🔴 两个坑：
 *  1. dump 失败最常见的一句是 `ERROR: could not get idle state` —— 界面一直在动
 *     （视频、游戏、动画）时 uiautomator 等不到 idle。这时用 `--compressed` 再试一次，
 *     它不等 idle、直接输出最后一帧的树，够用。
 *  2. dump 期间屏幕如果被锁/切走，拿到的是别的界面 —— 所以这里**不缓存**，
 *     每次点「刷新」都重新 dump，并带上时间戳让界面能看出来是新的。
 */
export async function dumpUiTree(
  serial: string | undefined,
): Promise<UiDump & { at: number; compressed: boolean }> {
  const s = await ensureDevice(serial);
  const remote = '/sdcard/.adbeui_dump.xml';

  const tryDump = async (compressed: boolean) => {
    const res = await runAdb(
      ['-s', s, 'shell', `uiautomator dump ${compressed ? '--compressed ' : ''}${remote}`],
      { silent: true, source: 'UI 检查器', timeout: 30000 },
    );
    const text = `${res.stdout}${res.stderr}`;
    if (/could not get idle state|ERROR|Killed/i.test(text) && !/dumped to/i.test(text)) {
      return null;
    }
    const cat = await runAdb(['-s', s, 'shell', `cat ${remote}`], {
      silent: true,
      source: 'UI 检查器',
      timeout: 20000,
    });
    const xml = cat.stdout || '';
    if (!xml.includes('<hierarchy')) return null;
    return parseUiDump(xml);
  };

  let compressed = false;
  let dump = await tryDump(false);
  if (!dump) {
    compressed = true;
    dump = await tryDump(true);
  }
  // 清理设备上的临时文件（失败也不影响结果）
  await runAdb(['-s', s, 'shell', `rm -f ${remote}`], { silent: true, timeout: 15000 });

  if (!dump) {
    throw new Error('抓取控件树失败：界面一直在动或当前窗口不支持 uiautomator');
  }

  log('success', 'UI 检查器', `已抓取 ${dump.nodes.length} 个控件${compressed ? '（compressed 模式）' : ''}`);
  return { ...dump, at: Date.now(), compressed };
}
