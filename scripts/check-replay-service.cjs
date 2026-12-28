/*
 * 即时回放主进程服务检查（v1.2.2）：不连设备，验证「缓存 → 手动保存 / 意外中断自动保存 /
 * 崩溃恢复 / 正常停止与退出丢弃」整条状态机。
 * 缓存用 scripts/lib/synth-mkv.cjs 手搓一段 150s 的 scrcpy 风格 mkv；
 * 回放时长设为 1 分钟，所以手动保存必须走裁剪（结果应为 ~60s）。
 *
 * 运行：python scripts/run-electron.py scripts/check-replay-service.cjs --watch ui-shots/_replay-service.log --until "REPLAY SERVICE CHECK DONE" --timeout 120
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const LOG = path.join(__dirname, '..', 'ui-shots', '_replay-service.log');
fs.mkdirSync(path.dirname(LOG), { recursive: true });
fs.writeFileSync(LOG, '');
function say(s) {
  fs.appendFileSync(LOG, s + '\n');
  try {
    console.log(s);
  } catch {
    /* ignore */
  }
}
function assert(cond, msg) {
  if (!cond) {
    say('FAIL ' + msg);
    throw new Error(msg);
  }
  say('PASS ' + msg);
}

function listMkv(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.mkv'));
  } catch {
    return [];
  }
}

app
  .whenReady()
  .then(async () => {
    const root = path.join(app.getPath('userData'), 'replay-check');
    fs.rmSync(root, { recursive: true, force: true });
    const cacheDir = path.join(root, 'cache');
    const saveDir = path.join(root, 'save');
    fs.mkdirSync(cacheDir, { recursive: true });

    const settings = require(path.join(__dirname, '..', 'dist-electron', 'electron', 'services', 'settings.js'));
    const replay = require(path.join(__dirname, '..', 'dist-electron', 'electron', 'services', 'replay.js'));
    const { buildVideoOnlyMkv } = require('./lib/synth-mkv.cjs');

    const { file: sample } = buildVideoOnlyMkv({ durationMs: 150000, keyEveryMs: 2000, frameStepMs: 200 });
    assert(sample.length > 50 * 1024, `合成缓存 ${(sample.length / 1024).toFixed(0)} KB`);

    settings.saveSettings({
      replayEnabled: true,
      replayMinutes: 1,
      replayCacheDir: cacheDir,
      replaySaveDir: saveDir,
    });

    /* 0. 时长上限/下限 */
    assert(
      replay.clampReplayMinutes(0) === 1 &&
        replay.clampReplayMinutes(999) === 60 &&
        replay.clampReplayMinutes('bad') === 20,
      '回放时长限制在 1~60（非法回落 20）',
    );

    /* 1. 开关关闭 → 不录 */
    settings.saveSettings({ replayEnabled: false });
    assert(replay.beginReplayRecording('FAKE') === null, '开关关闭时 begin 返回 null');
    settings.saveSettings({ replayEnabled: true });

    /* 2. 开启 → 返回缓存路径；手动保存 = 裁剪最近 1 分钟、缓存仍在 */
    const p1 = replay.beginReplayRecording('FAKE');
    assert(p1 === path.join(cacheDir, 'replay_current.mkv'), '开启后缓存路径固定为 replay_current.mkv');
    fs.writeFileSync(p1, sample);
    assert(replay.isReplayRecording() === true, 'isReplayRecording() 为 true');

    const r = await replay.saveReplayNow();
    assert(r.trimmed === true && !r.fallback, '手动保存走裁剪（未退化成整段复制）');
    assert(path.dirname(r.path) === saveDir && fs.existsSync(r.path), '录像落在保存目录');
    assert(
      r.durationSec >= 58 && r.durationSec <= 61,
      `裁剪后时长约 60s（实测 ${r.durationSec}s）`,
    );
    assert(fs.existsSync(p1), '手动保存后缓存仍在（录制不中断）');
    assert(fs.existsSync(path.join(cacheDir, 'active.json')), '录制标记仍在');

    /* 3. 正常停止 → 丢弃缓存、不产生录像 */
    const n0 = listMkv(saveDir).length;
    await replay.endReplayRecording(true, 1);
    assert(!fs.existsSync(p1) && !fs.existsSync(path.join(cacheDir, 'active.json')), '正常停止清掉缓存与标记');
    assert(listMkv(saveDir).length === n0, '正常停止不产生录像');

    /* 4. 意外中断（scrcpy exit 2 = 设备断开）→ 自动保存一份 */
    const p2 = replay.beginReplayRecording('FAKE');
    fs.writeFileSync(p2, sample);
    await replay.endReplayRecording(false, 2);
    assert(listMkv(saveDir).length === n0 + 1, '意外中断自动保存一份录像');
    assert(!fs.existsSync(p2) && !fs.existsSync(path.join(cacheDir, 'active.json')), '意外中断保存后清掉缓存与标记');

    /* 5. 应用崩溃残留（active.json 未清）→ 启动恢复补存 */
    const p3 = replay.beginReplayRecording('FAKE');
    fs.writeFileSync(p3, sample);
    await replay.recoverReplayCache();
    assert(listMkv(saveDir).length === n0 + 2, '崩溃残留于启动时补存回放');
    assert(!fs.existsSync(p3) && !fs.existsSync(path.join(cacheDir, 'active.json')), '恢复后清掉缓存与标记');

    /* 6. 应用正常退出 → 丢弃未保存缓存 */
    const p4 = replay.beginReplayRecording('FAKE');
    fs.writeFileSync(p4, sample);
    replay.abortReplayOnQuit();
    assert(!fs.existsSync(p4) && !fs.existsSync(path.join(cacheDir, 'active.json')), '正常退出丢弃未保存缓存');
    assert(listMkv(saveDir).length === n0 + 2, '正常退出不产生录像');

    /* 7. 未录制时点保存 → 抛错（功能栏红闪） */
    let threw = false;
    try {
      await replay.saveReplayNow();
    } catch {
      threw = true;
    }
    assert(threw, '未录制时保存抛错');

    say('REPLAY SERVICE CHECK DONE');
    app.exit(0);
  })
  .catch((e) => {
    say('FAIL ' + String((e && e.stack) || e));
    try {
      app.exit(1);
    } catch {
      /* ignore */
    }
  });
