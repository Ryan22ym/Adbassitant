/*
 * MKV 裁剪 / 重封装（即时回放导出用）。
 *
 * 为什么自己写、不用 ffmpeg：
 *   随包的 bin/ 里只有 scrcpy 引用的 avcodec/avformat 等 DLL，**没有 ffmpeg.exe**。
 *   为一次「截最近 N 分钟」再往安装包里塞一个几十 MB 的 ffmpeg 不划算，
 *   而 scrcpy 的 mkv 录制只包含 1 条视频轨（可选 1 条音频轨），裁剪其实只需要：
 *   找到关键帧 → 把从那里往后的块按顺序重写成新的 Cluster。这里就是最小实现：
 *     · EBML 头、Tracks 原样保留；
 *     · Info 自己重建（源 Info 里的 Duration 是整个会话时长，直接抄进度条会错）；
 *     · BlockGroup / SimpleBlock 统一重写成 SimpleBlock（关键帧从 ReferenceBlock 推）；
 *     · Segment 大小先占位、写完 Cluster 后回填真实大小（未知大小也能播，但已知大小兼容性更好）。
 *
 * 🔴 不做重编码：块内容原样搬运，只把时间戳基准挪到 0。
 * 🔴 必须容忍「正在被 scrcpy 写」的文件：打开时拍一个快照大小，读出界一律按快照截断；
 *    末尾还没写完的 Cluster / 块直接丢掉，前面已经写进去的部分仍然可用。
 * 🔴 任何一处解析失败都兜底成「整文件复制」——用户点了保存必须拿到文件。
 */

import * as fs from 'fs';
import type { FileHandle } from 'fs/promises';

export interface TrimResult {
  /** 是否真的做了裁剪（false = 整段复制：片长本来就不超过 keepMs，或解析失败兜底） */
  trimmed: boolean;
  /** 源缓存里能读到的总时长（ms；兜底时为 0） */
  sourceDurationMs: number;
  /** 导出片段时长（ms，按最后一个块的时间戳估算；兜底时为 0） */
  keptMs: number;
  /** 解析/封装失败后走了整文件复制 */
  fallback?: boolean;
  /** 兜底原因（写日志用） */
  fallbackReason?: string;
}

/* ------------------------------------------------------------------ */
/* 元素 ID                                                             */
/* ------------------------------------------------------------------ */

const ID_EBML = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMESTAMP_SCALE = 0x2ad7b1;
const ID_MUXING_APP = 0x4d80;
const ID_WRITING_APP = 0x5741;
const ID_DURATION = 0x4489;
const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;
const ID_CLUSTER = 0x1f43b675;
const ID_TIMESTAMP = 0xe7;
const ID_SIMPLE_BLOCK = 0xa3;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_REFERENCE_BLOCK = 0xfb;
const ID_VOID = 0xec;
const ID_CRC32 = 0xbf;

/** Cluster 的子元素白名单：未知大小的 Cluster 靠「读到不在表里的 ID」判定结束 */
const CLUSTER_CHILDREN = new Set<number>([
  ID_TIMESTAMP,
  ID_SIMPLE_BLOCK,
  ID_BLOCK_GROUP,
  0xab /* PrevSize */,
  0xa7 /* Position */,
  0x5854 /* SilentTracks */,
  ID_VOID,
  ID_CRC32,
]);

/* ------------------------------------------------------------------ */
/* 低层读取（同步 fd，只读很小的头部，块内容用 seek 跳过）                */
/* ------------------------------------------------------------------ */

interface IdInfo {
  id: number;
  len: number;
}

function readId(buf: Buffer, off: number): IdInfo | null {
  if (off >= buf.length) return null;
  const b = buf[off];
  let len = 0;
  if (b & 0x80) len = 1;
  else if (b & 0x40) len = 2;
  else if (b & 0x20) len = 3;
  else if (b & 0x10) len = 4;
  else return null;
  if (off + len > buf.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + buf[off + i];
  return { id, len };
}

interface SizeInfo {
  size: number;
  len: number;
  unknown: boolean;
}

function readSize(buf: Buffer, off: number): SizeInfo | null {
  if (off >= buf.length) return null;
  const b = buf[off];
  if (b === 0) return null;
  let len = 1;
  while (len <= 8 && (b & (0x80 >> (len - 1))) === 0) len++;
  if (len > 8 || off + len > buf.length) return null;
  const mask = (1 << (8 - len)) - 1;
  let allOnes = (b & mask) === mask;
  for (let i = 1; i < len; i++) if (buf[off + i] !== 0xff) allOnes = false;
  if (allOnes) return { size: 0, len, unknown: true };
  let v = b & mask;
  for (let i = 1; i < len; i++) v = v * 256 + buf[off + i];
  if (len === 8 && v > Number.MAX_SAFE_INTEGER) return null;
  return { size: v, len, unknown: false };
}

interface ElHeader {
  id: number;
  size: number;
  unknown: boolean;
  headerLen: number;
  dataStart: number;
}

function readElHeader(fd: number, pos: number, limit: number): ElHeader | null {
  const room = limit - pos;
  if (room < 2) return null;
  const buf = Buffer.allocUnsafe(Math.min(16, room));
  const n = fs.readSync(fd, buf, 0, buf.length, pos);
  if (n < 2) return null;
  const idInfo = readId(buf, 0);
  if (!idInfo) return null;
  const sizeInfo = readSize(buf, idInfo.len);
  if (!sizeInfo) return null;
  const headerLen = idInfo.len + sizeInfo.len;
  if (headerLen > n) return null;
  return {
    id: idInfo.id,
    size: sizeInfo.size,
    unknown: sizeInfo.unknown,
    headerLen,
    dataStart: pos + headerLen,
  };
}

function readElFromBuffer(buf: Buffer, off: number): (ElHeader & { end: number }) | null {
  if (off < 0 || off >= buf.length) return null;
  const idInfo = readId(buf, off);
  if (!idInfo) return null;
  const sizeInfo = readSize(buf, off + idInfo.len);
  if (!sizeInfo || sizeInfo.unknown) return null;
  const headerLen = idInfo.len + sizeInfo.len;
  const dataStart = off + headerLen;
  const end = dataStart + sizeInfo.size;
  if (end > buf.length) return null;
  return { id: idInfo.id, size: sizeInfo.size, unknown: false, headerLen, dataStart, end };
}

function readExactSync(fd: number, pos: number, len: number): Buffer {
  const buf = Buffer.allocUnsafe(len);
  let done = 0;
  while (done < len) {
    const n = fs.readSync(fd, buf, done, len - done, pos + done);
    if (n <= 0) return buf.subarray(0, done);
    done += n;
  }
  return buf;
}

function readUintAt(fd: number, pos: number, len: number): number {
  if (len < 1 || len > 8) return 0;
  const b = readExactSync(fd, pos, len);
  let v = 0;
  for (let i = 0; i < b.length; i++) v = v * 256 + b[i];
  return v;
}

function readUintBuf(buf: Buffer, off: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len && off + i < buf.length; i++) v = v * 256 + buf[off + i];
  return v;
}

/* ------------------------------------------------------------------ */
/* 编码                                                                */
/* ------------------------------------------------------------------ */

function encodeId(id: number): Buffer {
  if (id <= 0xff) return Buffer.from([id]);
  if (id <= 0xffff) return Buffer.from([(id >>> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) return Buffer.from([(id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
  return Buffer.from([(id >>> 24) & 0xff, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
}

/** EBML 变长整数（大小字段）：fixedLen 用于 Segment 那个要回填的占位 */
function encodeSize(n: number, fixedLen?: number): Buffer {
  let len = fixedLen ?? 1;
  if (!fixedLen) {
    while (len <= 8 && n >= Math.pow(2, 7 * len) - 1) len++;
  } else if (n >= Math.pow(2, 7 * fixedLen)) {
    throw new Error('元素过大（超出占位长度）');
  }
  if (len > 8) throw new Error('元素过大');
  const out = Buffer.alloc(len);
  let v = Math.floor(n);
  for (let i = len - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  out[0] |= 1 << (8 - len);
  return out;
}

function encodeUint(n: number): Buffer {
  if (n <= 0) return Buffer.from([0]);
  const bytes: number[] = [];
  let v = Math.floor(n);
  while (v > 0) {
    bytes.unshift(v % 256);
    v = Math.floor(v / 256);
  }
  return Buffer.from(bytes);
}

function encodeFloat(n: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(n, 0);
  return b;
}

function encodeHeader(id: number, payloadLen: number): Buffer {
  return Buffer.concat([encodeId(id), encodeSize(payloadLen)]);
}

function encodeElement(id: number, payload: Buffer): Buffer {
  return Buffer.concat([encodeHeader(id, payload.length), payload]);
}

function encodeTrackVint(track: number): Buffer {
  if (track > 0 && track < 127) return Buffer.from([0x80 | track]);
  return encodeSize(track);
}

/* ------------------------------------------------------------------ */
/* 块解析                                                              */
/* ------------------------------------------------------------------ */

interface BlockInfo {
  /** 块元素（SimpleBlock / BlockGroup）在源文件里的起始偏移，用于对齐起点 */
  offset: number;
  track: number;
  /** 相对所在 Cluster 时间戳的偏移（ms，有符号） */
  rel: number;
  /** SimpleBlock 的标志位；BlockGroup 归一成 0x80/0x00 */
  flags: number;
  key: boolean;
  /** 帧数据（= SimpleBlock/Block 负载去掉 track+rel+flags 之后） */
  payloadOffset: number;
  payloadSize: number;
}

function readBlockHeader(
  fd: number,
  pos: number,
): { track: number; rel: number; flags: number; headLen: number } | null {
  const buf = Buffer.allocUnsafe(12);
  const n = fs.readSync(fd, buf, 0, 12, pos);
  if (n < 4) return null;
  const b0 = buf[0];
  let tlen = 0;
  if (b0 & 0x80) tlen = 1;
  else if (b0 & 0x40) tlen = 2;
  else if (b0 & 0x20) tlen = 3;
  else if (b0 & 0x10) tlen = 4;
  else return null;
  if (n < tlen + 3) return null;
  let track = b0 & ((1 << (8 - tlen)) - 1);
  for (let i = 1; i < tlen; i++) track = track * 256 + buf[i];
  const rel = buf.readInt16BE(tlen);
  const flags = buf[tlen + 2];
  return { track, rel, flags, headLen: tlen + 3 };
}

function parseBlock(fd: number, elPos: number, el: ElHeader): BlockInfo | null {
  const end = el.dataStart + el.size;
  if (el.id === ID_SIMPLE_BLOCK) {
    const bh = readBlockHeader(fd, el.dataStart);
    if (!bh) return null;
    const payloadOffset = el.dataStart + bh.headLen;
    const payloadSize = end - payloadOffset;
    if (payloadSize < 0) return null;
    return {
      offset: elPos,
      track: bh.track,
      rel: bh.rel,
      flags: bh.flags,
      key: (bh.flags & 0x80) !== 0,
      payloadOffset,
      payloadSize,
    };
  }
  if (el.id === ID_BLOCK_GROUP) {
    let p = el.dataStart;
    let blockStart = -1;
    let blockSize = 0;
    let hasRef = false;
    while (p + 2 <= end) {
      const ch = readElHeader(fd, p, end);
      if (!ch || ch.unknown) break;
      if (ch.id === ID_BLOCK) {
        blockStart = ch.dataStart;
        blockSize = ch.size;
      } else if (ch.id === ID_REFERENCE_BLOCK) {
        hasRef = true;
      }
      p = ch.dataStart + ch.size;
    }
    if (blockStart < 0) return null;
    const bh = readBlockHeader(fd, blockStart);
    if (!bh) return null;
    const payloadOffset = blockStart + bh.headLen;
    const payloadSize = blockSize - bh.headLen;
    if (payloadSize < 0) return null;
    // Block 里的 flags 字节没有关键帧位：BlockGroup 缺 ReferenceBlock 即关键帧
    return {
      offset: elPos,
      track: bh.track,
      rel: bh.rel,
      flags: hasRef ? 0x00 : 0x80,
      key: !hasRef,
      payloadOffset,
      payloadSize,
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Tracks 解析（找视频轨号：切 Cluster 只认视频关键帧，音频块总带关键帧位） */
/* ------------------------------------------------------------------ */

function parseVideoTrack(raw: Buffer): number | null {
  const top = readElFromBuffer(raw, 0);
  if (!top || top.id !== ID_TRACKS) return null;
  let p = top.dataStart;
  while (p + 2 <= top.end) {
    const entry = readElFromBuffer(raw, p);
    if (!entry) break;
    if (entry.id === ID_TRACK_ENTRY) {
      let q = entry.dataStart;
      let number = 0;
      let type = 0;
      while (q + 2 <= entry.end) {
        const ch = readElFromBuffer(raw, q);
        if (!ch) break;
        if (ch.id === ID_TRACK_NUMBER) number = readUintBuf(raw, ch.dataStart, ch.size);
        else if (ch.id === ID_TRACK_TYPE) type = readUintBuf(raw, ch.dataStart, ch.size);
        q = ch.end;
      }
      if (type === 1 && number > 0) return number;
    }
    p = entry.end;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 第一遍：扫描（只读元素头，块内容用 seek 跳过）                         */
/* ------------------------------------------------------------------ */

interface KeyframeRef {
  ts: number;
  clusterOffset: number;
  blockOffset: number;
}

interface ScanResult {
  ebmlHeader: Buffer;
  tracksRaw: Buffer;
  videoTrack: number;
  keyframes: KeyframeRef[];
  firstTs: number;
  lastTs: number;
  blockCount: number;
}

function scanMkv(fd: number, fileSize: number): ScanResult {
  const ebml = readElHeader(fd, 0, fileSize);
  if (!ebml || ebml.id !== ID_EBML || ebml.unknown) throw new Error('不是 Matroska 文件（缺 EBML 头）');
  const ebmlEnd = ebml.dataStart + ebml.size;
  if (ebmlEnd > fileSize) throw new Error('EBML 头不完整');
  const ebmlHeader = readExactSync(fd, 0, ebmlEnd);

  const seg = readElHeader(fd, ebmlEnd, fileSize);
  if (!seg || seg.id !== ID_SEGMENT) throw new Error('缺 Segment');
  const segEnd = seg.unknown ? fileSize : Math.min(fileSize, seg.dataStart + seg.size);
  let pos = seg.dataStart;

  let tracksRaw: Buffer | null = null;
  let videoTrack = 1;
  const keyframes: KeyframeRef[] = [];
  let firstTs = -1;
  let lastTs = -1;
  let blockCount = 0;

  while (pos + 2 <= segEnd) {
    const h = readElHeader(fd, pos, segEnd);
    if (!h) break;
    if (h.id === ID_CLUSTER) {
      const clusterStart = pos;
      const limit = h.unknown ? segEnd : Math.min(segEnd, h.dataStart + h.size);
      let p = h.dataStart;
      let clusterTs = 0;
      while (p + 2 <= limit) {
        const ch = readElHeader(fd, p, limit);
        if (!ch) break;
        if (h.unknown && !CLUSTER_CHILDREN.has(ch.id)) break;
        if (ch.id === ID_TIMESTAMP) {
          if (ch.unknown || ch.dataStart + ch.size > limit || ch.size > 8) break;
          clusterTs = readUintAt(fd, ch.dataStart, ch.size);
          p = ch.dataStart + ch.size;
        } else if (ch.id === ID_SIMPLE_BLOCK || ch.id === ID_BLOCK_GROUP) {
          if (ch.unknown || ch.dataStart + ch.size > limit) break;
          const blk = parseBlock(fd, p, ch);
          if (blk) {
            blockCount++;
            const abs = clusterTs + blk.rel;
            if (firstTs < 0 || abs < firstTs) firstTs = abs;
            if (abs > lastTs) lastTs = abs;
            if (blk.key && blk.track === videoTrack) {
              keyframes.push({ ts: abs, clusterOffset: clusterStart, blockOffset: p });
            }
          }
          p = ch.dataStart + ch.size;
        } else {
          if (ch.unknown) break;
          p = ch.dataStart + ch.size;
        }
      }
      pos = h.unknown ? p : limit;
      if (pos <= clusterStart) break;
    } else if (h.id === ID_TRACKS) {
      if (h.unknown || h.dataStart + h.size > segEnd) break;
      if (h.size <= 8 << 20) {
        tracksRaw = readExactSync(fd, pos, h.headerLen + h.size);
        const vt = parseVideoTrack(tracksRaw);
        if (vt) videoTrack = vt;
      }
      pos = h.dataStart + h.size;
    } else {
      if (h.unknown) break;
      pos = h.dataStart + h.size;
    }
  }

  if (!tracksRaw) throw new Error('缺 Tracks');
  return { ebmlHeader, tracksRaw, videoTrack, keyframes, firstTs, lastTs, blockCount };
}

/* ------------------------------------------------------------------ */
/* 第二遍：写出（重写 Cluster；块内容原样搬运）                           */
/* ------------------------------------------------------------------ */

class ByteSink {
  private buf: Buffer;
  private len = 0;
  /** 已经真正落盘的字节数（同时是下一次写入的文件位置） */
  private written = 0;

  constructor(private fh: FileHandle, size = 4 << 20) {
    this.buf = Buffer.allocUnsafe(size);
  }

  /** 逻辑写位置（含还在缓冲里的部分） */
  get position(): number {
    return this.written + this.len;
  }

  private async flush() {
    if (!this.len) return;
    const chunk = this.buf.subarray(0, this.len);
    const { bytesWritten } = await this.fh.write(chunk, 0, this.len, this.written);
    this.written += bytesWritten;
    this.len = 0;
  }

  async write(data: Buffer) {
    let off = 0;
    while (off < data.length) {
      if (this.len === this.buf.length) await this.flush();
      const n = Math.min(this.buf.length - this.len, data.length - off);
      data.copy(this.buf, this.len, off, off + n);
      this.len += n;
      off += n;
    }
  }

  async copyFrom(srcFd: number, srcPos: number, len: number) {
    let done = 0;
    while (done < len) {
      if (this.len === this.buf.length) await this.flush();
      const want = Math.min(this.buf.length - this.len, len - done);
      const n = fs.readSync(srcFd, this.buf, this.len, want, srcPos + done);
      if (n <= 0) break;
      this.len += n;
      done += n;
    }
  }

  async writeAt(data: Buffer, pos: number) {
    await this.fh.write(data, 0, data.length, pos);
  }

  async finish() {
    await this.flush();
  }
}

function buildInfo(durationMs: number): Buffer {
  return encodeElement(
    ID_INFO,
    Buffer.concat([
      encodeElement(ID_TIMESTAMP_SCALE, encodeUint(1000000)),
      encodeElement(ID_MUXING_APP, Buffer.from('ADB Assistant', 'utf8')),
      encodeElement(ID_WRITING_APP, Buffer.from('ADB Assistant Replay', 'utf8')),
      encodeElement(ID_DURATION, encodeFloat(Math.max(0, durationMs))),
    ]),
  );
}

const CLUSTER_MAX_MS = 30000;
const CLUSTER_MAX_BYTES = 4 << 20;
const SEGMENT_SIZE_FIELD_LEN = 8;

interface OutBlock {
  blk: BlockInfo;
  abs: number;
  rel: number;
}

async function writeTrimmed(
  fdSrc: number,
  dstPath: string,
  segEnd: number,
  scan: ScanResult,
  chosen: KeyframeRef,
  base: number,
  keptMs: number,
): Promise<void> {
  const fh = await fs.promises.open(dstPath, 'w');
  try {
    const sink = new ByteSink(fh);
    await sink.write(scan.ebmlHeader);
    await sink.write(encodeId(ID_SEGMENT));
    const segSizePos = sink.position;
    // 先占位未知大小，Cluster 写完回填真实值
    await sink.write(Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
    await sink.write(buildInfo(keptMs));
    await sink.write(scan.tracksRaw);

    let started = false;
    let clusterBase = 0;
    let clusterBlocks: OutBlock[] = [];
    let clusterBytes = 0;

    const flushCluster = async () => {
      if (!clusterBlocks.length) return;
      const tsElem = encodeElement(ID_TIMESTAMP, encodeUint(clusterBase));
      let payloadLen = tsElem.length;
      const prepared = clusterBlocks.map((b) => {
        const blockHeadLen = encodeTrackVint(b.blk.track).length + 3;
        const blkPayloadLen = blockHeadLen + b.blk.payloadSize;
        const elHeader = encodeHeader(ID_SIMPLE_BLOCK, blkPayloadLen);
        payloadLen += elHeader.length + blkPayloadLen;
        return { ...b, elHeader, blockHeadLen };
      });
      await sink.write(encodeHeader(ID_CLUSTER, payloadLen));
      await sink.write(tsElem);
      for (const item of prepared) {
        await sink.write(item.elHeader);
        const tv = encodeTrackVint(item.blk.track);
        const bh = Buffer.alloc(tv.length + 3);
        tv.copy(bh, 0);
        bh.writeInt16BE(Math.max(-32768, Math.min(32767, item.rel)), tv.length);
        bh[tv.length + 2] = item.blk.flags;
        await sink.write(bh);
        await sink.copyFrom(fdSrc, item.blk.payloadOffset, item.blk.payloadSize);
      }
      clusterBlocks = [];
      clusterBytes = 0;
    };

    const acceptBlock = async (blk: BlockInfo, clusterTs: number) => {
      const abs = clusterTs + blk.rel;
      const relBase = Math.max(0, abs - base);
      if (clusterBlocks.length === 0) {
        clusterBase = relBase;
      } else {
        const rel = relBase - clusterBase;
        const isVideoKey = blk.track === scan.videoTrack && blk.key;
        if (isVideoKey || rel < 0 || rel > CLUSTER_MAX_MS || rel > 32767 || clusterBytes > CLUSTER_MAX_BYTES) {
          await flushCluster();
          clusterBase = relBase;
        }
      }
      clusterBlocks.push({ blk, abs, rel: relBase - clusterBase });
      clusterBytes += blk.payloadSize + 16;
    };

    let pos = chosen.clusterOffset;
    while (pos + 2 <= segEnd) {
      const h = readElHeader(fdSrc, pos, segEnd);
      if (!h) break;
      if (h.id !== ID_CLUSTER) {
        if (h.unknown) break;
        pos = h.dataStart + h.size;
        continue;
      }
      const clusterStart = pos;
      const limit = h.unknown ? segEnd : Math.min(segEnd, h.dataStart + h.size);
      let p = h.dataStart;
      let clusterTs = 0;
      while (p + 2 <= limit) {
        const ch = readElHeader(fdSrc, p, limit);
        if (!ch) break;
        if (h.unknown && !CLUSTER_CHILDREN.has(ch.id)) break;
        if (ch.id === ID_TIMESTAMP) {
          if (ch.unknown || ch.dataStart + ch.size > limit || ch.size > 8) break;
          clusterTs = readUintAt(fdSrc, ch.dataStart, ch.size);
          p = ch.dataStart + ch.size;
        } else if (ch.id === ID_SIMPLE_BLOCK || ch.id === ID_BLOCK_GROUP) {
          if (ch.unknown || ch.dataStart + ch.size > limit) break;
          const blk = parseBlock(fdSrc, p, ch);
          if (blk) {
            if (started) {
              await acceptBlock(blk, clusterTs);
            } else if (p === chosen.blockOffset) {
              started = true;
              await acceptBlock(blk, clusterTs);
            }
          }
          p = ch.dataStart + ch.size;
        } else {
          if (ch.unknown) break;
          p = ch.dataStart + ch.size;
        }
      }
      pos = h.unknown ? p : limit;
      if (pos <= clusterStart) break;
    }
    await flushCluster();
    if (!started) throw new Error('找不到回放起点');

    await sink.finish();
    const dataSize = sink.position - (segSizePos + SEGMENT_SIZE_FIELD_LEN);
    const sizeField = encodeSize(dataSize, SEGMENT_SIZE_FIELD_LEN);
    await sink.writeAt(sizeField, segSizePos);
  } finally {
    await fh.close();
  }
}

async function copySnapshot(fd: number, dstPath: string, size: number): Promise<void> {
  const fh = await fs.promises.open(dstPath, 'w');
  try {
    const buf = Buffer.allocUnsafe(4 << 20);
    let pos = 0;
    while (pos < size) {
      const want = Math.min(buf.length, size - pos);
      const n = fs.readSync(fd, buf, 0, want, pos);
      if (n <= 0) break;
      let off = 0;
      while (off < n) {
        const { bytesWritten } = await fh.write(buf, off, n - off, pos + off);
        if (bytesWritten <= 0) break;
        off += bytesWritten;
      }
      pos += n;
    }
  } finally {
    await fh.close();
  }
}

/**
 * 把 src（正在写入的 scrcpy mkv 缓存）裁成「最近 keepMs 毫秒」写到 dst。
 *
 * - 片长本来就不超过 keepMs：整文件快照复制（最快、零风险）；
 * - 需要裁剪：从 >= cutoff 的第一个视频关键帧开始重封装（最多多带一个 GOP，约 10s）；
 * - 解析/封装任何一步失败：兜底整文件复制，并在结果里标 fallback。
 */
export async function trimMkv(src: string, dst: string, keepMs: number): Promise<TrimResult> {
  const fd = fs.openSync(src, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 64) throw new Error('缓存文件为空');
    try {
      const scan = scanMkv(fd, size);
      if (scan.lastTs < 0 || scan.firstTs < 0 || !scan.keyframes.length) {
        throw new Error('缓存里还没有可用的视频帧');
      }
      const sourceDurationMs = Math.max(0, scan.lastTs - scan.firstTs);
      const keep = Math.max(1000, keepMs);
      if (sourceDurationMs <= keep) {
        await copySnapshot(fd, dst, size);
        return { trimmed: false, sourceDurationMs, keptMs: sourceDurationMs };
      }
      const cutoff = scan.lastTs - keep;
      const chosen = scan.keyframes.find((k) => k.ts >= cutoff) ?? scan.keyframes[scan.keyframes.length - 1];
      const base = chosen.ts;
      const keptMs = Math.max(0, scan.lastTs - base);
      await writeTrimmed(fd, dst, size, scan, chosen, base, keptMs);
      return { trimmed: true, sourceDurationMs, keptMs };
    } catch (err) {
      // 兜底：整段复制。用户点了保存必须拿到文件，哪怕是未裁剪的整段。
      await copySnapshot(fd, dst, size);
      return {
        trimmed: false,
        sourceDurationMs: 0,
        keptMs: 0,
        fallback: true,
        fallbackReason: (err as Error)?.message || String(err),
      };
    }
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}
