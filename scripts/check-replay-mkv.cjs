/*
 * 即时回放缓存裁剪器（mkv-trim.ts）回归检查（v1.2.2）。
 *
 * 没用真实设备录一段 mkv，而是用脚本按 ffmpeg matroska 封装的结构手搓一段
 * 「像 scrcpy 写出来的」缓存：
 *   · 视频轨 1（关键帧每 ~2s）+ 音频轨 2（每块都带关键帧位，用来抓「按音频切 Cluster」的 bug）
 *   · 前面 Cluster 已知大小、最后一个 Cluster 未知大小（录制中就是这样）
 *   · 末尾故意截断成半个块（模拟点了保存那一刻 scrcpy 还在写）
 * 然后直接调 dist-electron 里编译好的 trimMkv，独立解析输出检查：
 *   裁剪起点是否落在关键帧 / 片段时长 / Segment 大小回填 / Tracks 原样 / 块数 / 时间戳连续。
 *
 * 运行：node scripts/check-replay-mkv.cjs（先 tsc -p tsconfig.electron.json）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const trimmerPath = path.join(__dirname, '..', 'dist-electron', 'electron', 'services', 'mkv-trim.js');
if (!fs.existsSync(trimmerPath)) {
  console.error('先编译 electron：dist-electron 里没有 mkv-trim.js');
  process.exit(2);
}
const { trimMkv } = require(trimmerPath);

/* ---------------- EBML 编码（独立实现，不复用被测代码） ---------------- */

function encId(id) {
  if (id <= 0xff) return Buffer.from([id]);
  if (id <= 0xffff) return Buffer.from([(id >>> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) return Buffer.from([(id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
  return Buffer.from([(id >>> 24) & 0xff, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
}
function encSize(n, fixed = 0) {
  let len = fixed || 1;
  if (!fixed) while (len <= 8 && n >= Math.pow(2, 7 * len) - 1) len++;
  const out = Buffer.alloc(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  out[0] |= 1 << (8 - len);
  return out;
}
function el(id, payload) {
  return Buffer.concat([encId(id), encSize(payload.length), payload]);
}
function uint(n) {
  if (n <= 0) return Buffer.from([0]);
  const a = [];
  while (n > 0) {
    a.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Buffer.from(a);
}
function flt(n) {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(n, 0);
  return b;
}
function str(s) {
  return Buffer.from(s, 'utf8');
}
function elUint(id, n) {
  return el(id, uint(n));
}

/* ---------------- 手搓一段「scrcpy 风格」缓存 ---------------- */

function buildCache(opts = {}) {
  const durationMs = opts.durationMs ?? 30000;
  const keyEveryMs = opts.keyEveryMs ?? 2000;
  const vStep = 33;
  const aStep = 20;

  /** @type {{ts:number, track:1|2, key:boolean, data:Buffer}[]} */
  const blocks = [];
  let videoCount = 0;
  for (let ts = 0; ts <= durationMs; ts += vStep) {
    const key = ts === 0 || Math.floor(ts / keyEveryMs) !== Math.floor((ts - vStep) / keyEveryMs);
    const data = Buffer.alloc(320, videoCount & 0xff);
    data.writeUInt32BE(videoCount, 0);
    blocks.push({ ts, track: 1, key, data });
    videoCount++;
  }
  let audioCount = 0;
  if (opts.withAudio !== false) {
    for (let ts = 0; ts <= durationMs; ts += aStep) {
      const data = Buffer.alloc(48, 0xaa);
      data.writeUInt32BE(audioCount, 0);
      blocks.push({ ts, track: 2, key: true, data });
      audioCount++;
    }
  }
  // 同一时间戳视频在前、音频在后；其余按时间戳稳定排序
  const order = blocks.map((b, i) => ({ b, i }));
  order.sort((x, y) => x.b.ts - y.b.ts || x.i - y.i);
  const sorted = order.map((x) => x.b);

  // 按 5s 切 Cluster，最后一个 Cluster 用未知大小
  const clusters = [];
  let cur = null;
  for (const b of sorted) {
    if (!cur || b.ts - cur.ts >= 5000) {
      cur = { ts: b.ts, blocks: [] };
      clusters.push(cur);
    }
    cur.blocks.push(b);
  }

  const encBlock = (b, clusterTs) => {
    const payload = Buffer.concat([
      Buffer.from([b.track === 1 ? 0x81 : 0x82]),
      Buffer.from([(b.ts - clusterTs) >> 8 & 0xff, (b.ts - clusterTs) & 0xff]),
      Buffer.from([b.key ? 0x80 : 0x00]),
      b.data,
    ]);
    return el(0xa3, payload);
  };

  const clusterBufs = clusters.map((c, idx) => {
    const body = Buffer.concat([
      elUint(0xe7, c.ts),
      ...c.blocks.map((b) => encBlock(b, c.ts)),
    ]);
    const last = idx === clusters.length - 1 && opts.lastClusterUnknown !== false;
    const header = Buffer.concat([
      encId(0x1f43b675),
      last ? Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]) : encSize(body.length),
    ]);
    return Buffer.concat([header, body]);
  });

  const tracks = el(
    0x1654ae6b,
    Buffer.concat([
      el(
        0xae,
        Buffer.concat([
          elUint(0xd7, 1),
          elUint(0x83, 1),
          el(0x86, str('V_MPEG4/ISO/AVC')),
          el(0x63a2, Buffer.from([1, 0x42, 0x00, 0x1e, 0xff])),
        ]),
      ),
      el(
        0xae,
        Buffer.concat([
          elUint(0xd7, 2),
          elUint(0x83, 2),
          el(0x86, str('A_OPUS')),
          el(0x63a2, Buffer.from([0x4f, 0x70, 0x75, 0x73])),
        ]),
      ),
    ]),
  );

  const info = el(
    0x1549a966,
    Buffer.concat([
      elUint(0x2ad7b1, 1000000),
      // 故意放一个「整段会话」的假 Duration，验证输出会重建 Info 而不是照抄
      el(0x4489, flt(999999)),
      el(0x4d80, str('synthetic')),
      el(0x5741, str('synthetic')),
    ]),
  );

  const ebmlHeader = el(
    0x1a45dfa3,
    Buffer.concat([
      elUint(0x4286, 1),
      elUint(0x42f7, 1),
      elUint(0x42f2, 4),
      elUint(0x42f3, 8),
      el(0x4282, str('matroska')),
      elUint(0x4287, 4),
      elUint(0x4285, 2),
    ]),
  );

  // Segment 故意用未知大小（ffmpeg 边写边录时就是这样，结束后才会回填）
  const segment = Buffer.concat([
    encId(0x18538067),
    Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    info,
    tracks,
    ...clusterBufs,
  ]);
  const file = Buffer.concat([ebmlHeader, segment]);
  return { file, sorted, tracks: tracks.toString('hex') };
}

/* ---------------- 输出解析（独立实现） ---------------- */

function parseOut(file) {
  function rId(buf, off) {
    const b = buf[off];
    const len = b & 0x80 ? 1 : b & 0x40 ? 2 : b & 0x20 ? 3 : b & 0x10 ? 4 : 0;
    let id = 0;
    for (let i = 0; i < len; i++) id = id * 256 + buf[off + i];
    return { id, len };
  }
  function rSize(buf, off) {
    const b = buf[off];
    let len = 1;
    while (len <= 8 && !(b & (0x80 >> (len - 1)))) len++;
    const mask = (1 << (8 - len)) - 1;
    let v = b & mask;
    let allOnes = v === mask;
    for (let i = 1; i < len; i++) {
      v = v * 256 + buf[off + i];
      if (buf[off + i] !== 0xff) allOnes = false;
    }
    return { size: allOnes ? -1 : v, len };
  }
  function rUint(buf, off, len) {
    let v = 0;
    for (let i = 0; i < len; i++) v = v * 256 + buf[off + i];
    return v;
  }
  let pos = 0;
  const e0 = rId(file, pos);
  const s0 = rSize(file, pos + e0.len);
  if (e0.id !== 0x1a45dfa3) throw new Error('输出 EBML 头不对');
  if (s0.size < 0) throw new Error('输出 EBML 头大小未知');
  pos += e0.len + s0.len + s0.size;
  const segId = rId(file, pos);
  const segSize = rSize(file, pos + segId.len);
  if (segId.id !== 0x18538067) throw new Error('输出缺 Segment');
  if (segSize.size < 0) throw new Error('输出 Segment 大小没有回填');
  const segDataStart = pos + segId.len + segSize.len;
  if (segDataStart + segSize.size !== file.length) {
    throw new Error(`Segment 大小对不上：声明 ${segSize.size}，实际 ${file.length - segDataStart}`);
  }
  pos = segDataStart;
  const end = file.length;
  let duration = null;
  let tracksHex = null;
  /** @type {{ts:number,track:number,key:boolean,data:Buffer}[]} */
  const blocks = [];
  const clusters = [];
  while (pos + 2 <= end) {
    const id = rId(file, pos);
    const sz = rSize(file, pos + id.len);
    const dataStart = pos + id.len + sz.len;
    if (sz.size < 0) throw new Error('输出里还有未知大小的元素');
    const dataEnd = dataStart + sz.size;
    if (dataEnd > end) throw new Error('输出元素越界');
    if (id.id === 0x1549a966) {
      let q = dataStart;
      while (q + 2 <= dataEnd) {
        const cid = rId(file, q);
        const csz = rSize(file, q + cid.len);
        const cs = q + cid.len + csz.len;
        if (cid.id === 0x4489) duration = file.readDoubleBE(cs);
        q = cs + csz.size;
      }
    } else if (id.id === 0x1654ae6b) {
      tracksHex = file.subarray(pos, dataEnd).toString('hex');
    } else if (id.id === 0x1f43b675) {
      let q = dataStart;
      let clusterTs = 0;
      const cluster = { ts: 0, firstTs: null, lastTs: null, count: 0 };
      while (q + 2 <= dataEnd) {
        const cid = rId(file, q);
        const csz = rSize(file, q + cid.len);
        const cs = q + cid.len + csz.len;
        if (cid.id === 0xe7) {
          clusterTs = rUint(file, cs, csz.size);
          cluster.ts = clusterTs;
        } else if (cid.id === 0xa3) {
          const b0 = file[cs];
          const tlen = b0 & 0x80 ? 1 : b0 & 0x40 ? 2 : 0;
          if (!tlen) throw new Error('输出 SimpleBlock 轨道号非法');
          let track = b0 & ((1 << (8 - tlen)) - 1);
          for (let i = 1; i < tlen; i++) track = track * 256 + file[cs + i];
          const rel = file.readInt16BE(cs + tlen);
          const flags = file[cs + tlen + 2];
          const ts = clusterTs + rel;
          const data = file.subarray(cs + tlen + 3, cs + csz.size);
          blocks.push({ ts, track, key: (flags & 0x80) !== 0, data });
          if (cluster.firstTs === null) cluster.firstTs = ts;
          cluster.lastTs = ts;
          cluster.count++;
        }
        q = cs + csz.size;
      }
      clusters.push(cluster);
    }
    pos = dataEnd;
  }
  return { duration, tracksHex, blocks, clusters };
}

/* ---------------- 断言 ---------------- */

let pass = 0;
function assert(cond, msg) {
  if (!cond) throw new Error('FAIL: ' + msg);
  pass++;
  console.log('  PASS ' + msg);
}

function simulateCut(sorted, keepMs) {
  const lastTs = sorted[sorted.length - 1].ts;
  const keep = Math.max(1000, keepMs);
  const videoKeys = sorted.filter((b) => b.track === 1 && b.key);
  const cutoff = lastTs - keep;
  const chosen = videoKeys.find((k) => k.ts >= cutoff) || videoKeys[videoKeys.length - 1];
  const idx = sorted.indexOf(chosen);
  const slice = sorted.slice(idx);
  return { chosen, slice, lastTs, keptMs: lastTs - chosen.ts };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-mkv-'));
  try {
    /* 场景 1：30s 缓存、回放时长 20s → 裁剪 */
    console.log('场景 1：30s 缓存裁最近 20s（含音频轨 + 末尾 Cluster 未知大小）');
    {
      const { file, sorted, tracks } = buildCache({ durationMs: 30000 });
      const src = path.join(tmp, 'cache30.mkv');
      const dst = path.join(tmp, 'out30.mkv');
      fs.writeFileSync(src, file);
      const r = await trimMkv(src, dst, 20000);
      const sim = simulateCut(sorted, 20000);
      assert(r.trimmed === true && !r.fallback, '发生了裁剪（trimmed=true）');
      const out = parseOut(fs.readFileSync(dst));
      assert(out.tracksHex === tracks, 'Tracks 原样保留');
      assert(out.blocks.length === sim.slice.length, `块数一致（${out.blocks.length} = ${sim.slice.length}）`);
      const outV = out.blocks.filter((b) => b.track === 1);
      const expV = sim.slice.filter((b) => b.track === 1);
      assert(out.blocks[0].track === 1 && out.blocks[0].key === true && out.blocks[0].ts === 0, '首块 = 视频关键帧，时间戳归零');
      assert(out.blocks[0].data.equals(sim.chosen.data), '首帧内容就是选中的那个关键帧');
      assert(outV.length === expV.length, `视频帧数一致（${outV.length}）`);
      assert(outV.every((b, i) => b.data.equals(expV[i].data)), '视频帧数据与源逐帧一致（未重编码/未丢帧）');
      let mono = true;
      for (let i = 1; i < out.blocks.length; i++) if (out.blocks[i].ts < out.blocks[i - 1].ts) mono = false;
      assert(mono, '输出块时间戳单调不减');
      const lastTsOut = out.blocks[out.blocks.length - 1].ts;
      assert(lastTsOut === sim.keptMs, `片段时长 = lastTs - 起点（${lastTsOut}ms）`);
      assert(Math.abs((out.duration || 0) - sim.keptMs) < 1, `Info.Duration 重建为 ${out.duration}ms（源里是 999999）`);
      assert(out.blocks[0].key && out.blocks[0].track === 1, '开头是关键帧');
      assert(out.clusters.length >= 2, `按关键帧/时长切了 ${out.clusters.length} 个 Cluster`);
      // 音频块都带关键帧位，验证没有把音频当切分点（否则 Cluster 数会爆炸）
      const audioKeyCount = out.blocks.filter((b) => b.track === 2 && b.key).length;
      assert(out.clusters.length < 40 && audioKeyCount > 100, '没有按音频关键帧位乱切 Cluster');
      console.log(`  info: base=${sim.chosen.ts}ms, kept=${sim.keptMs}ms, clusters=${out.clusters.length}, blocks=${out.blocks.length}`);
    }

    /* 场景 2：10s 缓存、回放时长 20s → 整段复制 */
    console.log('场景 2：10s 缓存 / 回放 20s → 整段复制');
    {
      const { file } = buildCache({ durationMs: 10000 });
      const src = path.join(tmp, 'cache10.mkv');
      const dst = path.join(tmp, 'out10.mkv');
      fs.writeFileSync(src, file);
      const r = await trimMkv(src, dst, 20000);
      assert(r.trimmed === false && !r.fallback, '不需要裁剪（trimmed=false）');
      assert(Buffer.compare(fs.readFileSync(src), fs.readFileSync(dst)) === 0, '输出与源逐字节一致');
    }

    /* 场景 3：末尾截断半个块（正好在写的时候点保存）+ 60s 缓存裁 20s */
    console.log('场景 3：60s 缓存（末尾截断成半个块）裁最近 20s');
    {
      const { file, sorted } = buildCache({ durationMs: 60000 });
      const truncated = file.subarray(0, file.length - 23);
      const src = path.join(tmp, 'cache60-cut.mkv');
      const dst = path.join(tmp, 'out60.mkv');
      fs.writeFileSync(src, truncated);
      // 源里最后那个块已经不完整：按「最后完整块」模拟
      const full = sorted.slice(0, sorted.length - 1);
      const r = await trimMkv(src, dst, 20000);
      const sim = simulateCut(full, 20000);
      assert(r.trimmed === true && !r.fallback, '截断缓存仍能正常裁剪');
      const out = parseOut(fs.readFileSync(dst));
      assert(out.blocks[0].key && out.blocks[0].ts === 0, '起点仍是关键帧且归零');
      assert(out.blocks[out.blocks.length - 1].ts <= sim.keptMs + 1, '只保留到最后一个完整块，没有半截帧');
      assert(out.duration > 19000 && out.duration < 21000, `Duration 落在 20s 附近（${out.duration}ms）`);
    }

    /* 场景 4：不是 mkv 的垃圾文件 → 兜底整段复制 */
    console.log('场景 4：垃圾文件 → 兜底整段复制');
    {
      const junk = Buffer.alloc(4096, 0x5a);
      const src = path.join(tmp, 'junk.mkv');
      const dst = path.join(tmp, 'junk-out.mkv');
      fs.writeFileSync(src, junk);
      const r = await trimMkv(src, dst, 20000);
      assert(r.fallback === true && r.trimmed === false, '标记为 fallback');
      assert(Buffer.compare(fs.readFileSync(src), fs.readFileSync(dst)) === 0, '兜底文件字节一致');
    }

    console.log(`\n全部通过（${pass} 项断言）`);
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((e) => {
  console.error(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
