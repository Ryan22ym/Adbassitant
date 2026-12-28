/*
 * 测试用「scrcpy 风格」MKV 生成器（仅视频轨，结构最小但合法）。
 * 给 check-replay-service.cjs 这类需要一份可用回放缓存的检查脚本用。
 */
const fs = require('fs');

function encId(id) {
  if (id <= 0xff) return Buffer.from([id]);
  if (id <= 0xffff) return Buffer.from([(id >>> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) return Buffer.from([(id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
  return Buffer.from([(id >>> 24) & 0xff, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
}
function encSize(n) {
  let len = 1;
  while (len <= 8 && n >= Math.pow(2, 7 * len) - 1) len++;
  const out = Buffer.alloc(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  out[0] |= 1 << (8 - len);
  return out;
}
const el = (id, payload) => Buffer.concat([encId(id), encSize(payload.length), payload]);
function uint(n) {
  if (n <= 0) return Buffer.from([0]);
  const a = [];
  while (n > 0) {
    a.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Buffer.from(a);
}
const elUint = (id, n) => el(id, uint(n));

/**
 * @param {{durationMs?: number, keyEveryMs?: number, frameStepMs?: number}} opts
 * @returns {{file: Buffer, keyTimes: number[]}}
 */
function buildVideoOnlyMkv(opts = {}) {
  const durationMs = opts.durationMs ?? 150000;
  const keyEveryMs = opts.keyEveryMs ?? 2000;
  const vStep = opts.frameStepMs ?? 200;

  const blocks = [];
  let idx = 0;
  for (let ts = 0; ts <= durationMs; ts += vStep) {
    const key = ts === 0 || Math.floor(ts / keyEveryMs) !== Math.floor((ts - vStep) / keyEveryMs);
    const data = Buffer.alloc(320, idx & 0xff);
    data.writeUInt32BE(idx, 0);
    blocks.push({ ts, key, data });
    idx++;
  }

  const clusters = [];
  let cur = null;
  for (const b of blocks) {
    if (!cur || b.ts - cur.ts >= 5000) {
      cur = { ts: b.ts, blocks: [] };
      clusters.push(cur);
    }
    cur.blocks.push(b);
  }

  const clusterBufs = clusters.map((c, ci) => {
    const body = Buffer.concat([
      elUint(0xe7, c.ts),
      ...c.blocks.map((b) =>
        el(
          0xa3,
          Buffer.concat([
            Buffer.from([0x81]),
            Buffer.from([((b.ts - c.ts) >> 8) & 0xff, (b.ts - c.ts) & 0xff]),
            Buffer.from([b.key ? 0x80 : 0x00]),
            b.data,
          ]),
        ),
      ),
    ]);
    const header =
      ci === clusters.length - 1
        ? Buffer.concat([encId(0x1f43b675), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])])
        : Buffer.concat([encId(0x1f43b675), encSize(body.length)]);
    return Buffer.concat([header, body]);
  });

  const tracks = el(
    0x1654ae6b,
    el(
      0xae,
      Buffer.concat([
        elUint(0xd7, 1),
        elUint(0x83, 1),
        el(0x86, Buffer.from('V_MPEG4/ISO/AVC', 'utf8')),
        el(0x63a2, Buffer.from([1, 0x42, 0x00, 0x1e, 0xff])),
      ]),
    ),
  );
  const info = el(
    0x1549a966,
    Buffer.concat([
      elUint(0x2ad7b1, 1000000),
      el(0x4489, (() => { const b = Buffer.alloc(8); b.writeDoubleBE(999999, 0); return b; })()),
      el(0x4d80, Buffer.from('synth', 'utf8')),
      el(0x5741, Buffer.from('synth', 'utf8')),
    ]),
  );
  const ebmlHeader = el(
    0x1a45dfa3,
    Buffer.concat([
      elUint(0x4286, 1),
      elUint(0x42f7, 1),
      elUint(0x42f2, 4),
      elUint(0x42f3, 8),
      el(0x4282, Buffer.from('matroska', 'utf8')),
      elUint(0x4287, 4),
      elUint(0x4285, 2),
    ]),
  );
  const segment = Buffer.concat([
    encId(0x18538067),
    Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    info,
    tracks,
    ...clusterBufs,
  ]);
  return { file: Buffer.concat([ebmlHeader, segment]), keyTimes: blocks.filter((b) => b.key).map((b) => b.ts) };
}

module.exports = { buildVideoOnlyMkv };
