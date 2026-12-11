export type Mp4VideoCodec = 'h264' | 'hevc' | 'av1' | 'vp9' | 'mp4v' | 'unknown' | 'none';
export type Mp4AudioCodec = 'aac' | 'other' | 'none';

export interface Mp4InspectionResult {
  isMp4: boolean;
  isFragmented: boolean;
  moovBeforeMdat: boolean;
  hasMoovHeader: boolean;
  hasMoovComplete: boolean;
  hasMdat: boolean;
  videoCodec: Mp4VideoCodec;
  audioCodec: Mp4AudioCodec;
  isWhatsAppSafeCodec: boolean;
}

const CONTAINER_BOXES = new Set([
  'moov',
  'trak',
  'mdia',
  'minf',
  'stbl',
  'edts',
  'dinf',
  'udta',
  'mvex'
]);

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) |
      (buf[offset + 1] << 16) |
      (buf[offset + 2] << 8) |
      buf[offset + 3]) >>>
    0
  );
}

function writeUint32BE(buf: Uint8Array, offset: number, value: number): void {
  const v = value >>> 0;
  buf[offset] = (v >>> 24) & 0xff;
  buf[offset + 1] = (v >>> 16) & 0xff;
  buf[offset + 2] = (v >>> 8) & 0xff;
  buf[offset + 3] = v & 0xff;
}

function readUint64BE(buf: Uint8Array, offset: number): number {
  const hi = readUint32BE(buf, offset);
  const lo = readUint32BE(buf, offset + 4);
  return hi * 4294967296 + lo;
}

function writeUint64BE(buf: Uint8Array, offset: number, value: number): void {
  const hi = Math.floor(value / 4294967296) >>> 0;
  const lo = (value >>> 0);
  writeUint32BE(buf, offset, hi);
  writeUint32BE(buf, offset + 4, lo);
}

function readAscii4(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(
    buf[offset],
    buf[offset + 1],
    buf[offset + 2],
    buf[offset + 3]
  );
}

function parseBoxHeader(
  buf: Uint8Array,
  offset: number,
  endLimit: number
): { size: number; type: string; headerLen: number } | null {
  if (offset + 8 > endLimit) return null;
  let size = readUint32BE(buf, offset);
  const type = readAscii4(buf, offset + 4);
  let headerLen = 8;
  if (size === 1) {
    if (offset + 16 > endLimit) return null;
    size = readUint64BE(buf, offset + 8);
    headerLen = 16;
  } else if (size === 0) {
    size = endLimit - offset;
  }
  if (size < headerLen) return null;
  return { size, type, headerLen };
}

function scanMoovContainer(
  buf: Uint8Array,
  start: number,
  end: number,
  state: {
    isFragmented: boolean;
    videoCodec: Mp4VideoCodec;
    audioCodec: Mp4AudioCodec;
  },
  depth = 0
): void {
  if (depth > 8) return;
  let offset = start;
  let count = 0;
  while (offset + 8 <= end && count < 256) {
    count++;
    const box = parseBoxHeader(buf, offset, end);
    if (!box) break;
    const boxEnd = Math.min(end, offset + box.size);
    const payloadStart = offset + box.headerLen;

    if (box.type === 'mvex' || box.type === 'moof') {
      state.isFragmented = true;
    } else if (box.type === 'stsd') {
      // FullBox header: version(1)+flags(3)+entry_count(4) = 8 bytes
      const entriesStart = payloadStart + 8;
      if (entriesStart + 8 <= boxEnd) {
        const entryCount = readUint32BE(buf, payloadStart + 4);
        let eOffset = entriesStart;
        const maxEntries = Math.min(entryCount || 8, 16);
        for (let i = 0; i < maxEntries && eOffset + 8 <= boxEnd; i++) {
          const entry = parseBoxHeader(buf, eOffset, boxEnd);
          if (!entry) break;
          const t = entry.type.toLowerCase();
          if (t === 'avc1' || t === 'avc3') {
            if (state.videoCodec === 'none' || state.videoCodec === 'unknown') {
              state.videoCodec = 'h264';
            }
          } else if (t === 'hvc1' || t === 'hev1' || t === 'hevc' || t === 'dvh1' || t === 'dvhe') {
            state.videoCodec = 'hevc';
          } else if (t === 'av01') {
            state.videoCodec = 'av1';
          } else if (t === 'vp09' || t === 'vp08') {
            state.videoCodec = 'vp9';
          } else if (t === 'mp4v') {
            if (state.videoCodec === 'none' || state.videoCodec === 'unknown') {
              state.videoCodec = 'mp4v';
            }
          } else if (t === 'mp4a') {
            if (state.audioCodec === 'none') state.audioCodec = 'aac';
          } else if (t === 'opus' || t === 'ac-3' || t === 'ec-3' || t === 'mp3 ' || t === '.mp3' || t === 'alac' || t === 'flac') {
            if (state.audioCodec === 'none') state.audioCodec = 'other';
          }
          eOffset += entry.size;
        }
      }
    } else if (CONTAINER_BOXES.has(box.type) && payloadStart + 8 <= boxEnd) {
      scanMoovContainer(buf, payloadStart, boxEnd, state, depth + 1);
    } else if (box.type === 'meta' && payloadStart + 12 <= boxEnd) {
      // meta is FullBox (4 bytes)
      scanMoovContainer(buf, payloadStart + 4, boxEnd, state, depth + 1);
    }

    if (offset + box.size > end) break;
    offset += box.size;
  }
}

/**
 * Fast pure-JS inspection of the leading bytes of an MP4 buffer.
 * Detects container layout, fragmentation, and video/audio sample codecs without spawning FFmpeg.
 */
export function inspectMp4HeaderBytes(buf: Uint8Array): Mp4InspectionResult {
  const result: Mp4InspectionResult = {
    isMp4: false,
    isFragmented: false,
    moovBeforeMdat: false,
    hasMoovHeader: false,
    hasMoovComplete: false,
    hasMdat: false,
    videoCodec: 'none',
    audioCodec: 'none',
    isWhatsAppSafeCodec: false
  };

  if (!buf || buf.byteLength < 12) return result;
  const firstType = readAscii4(buf, 4);
  if (firstType !== 'ftyp') return result;
  result.isMp4 = true;

  const codecState = {
    isFragmented: false,
    videoCodec: 'none' as Mp4VideoCodec,
    audioCodec: 'none' as Mp4AudioCodec
  };

  let offset = 0;
  let boxCount = 0;
  while (offset + 8 <= buf.byteLength && boxCount < 64) {
    boxCount++;
    const box = parseBoxHeader(buf, offset, buf.byteLength);
    if (!box) break;

    if (box.type === 'moof' || box.type === 'mvex') {
      result.isFragmented = true;
    } else if (box.type === 'mdat') {
      result.hasMdat = true;
    } else if (box.type === 'moov') {
      result.hasMoovHeader = true;
      if (!result.hasMdat) {
        result.moovBeforeMdat = true;
      }
      if (offset + box.size <= buf.byteLength) {
        result.hasMoovComplete = true;
      }
      const scanEnd = Math.min(buf.byteLength, offset + box.size);
      scanMoovContainer(buf, offset + box.headerLen, scanEnd, codecState, 0);
    }

    if (offset + box.size > buf.byteLength) break;
    offset += box.size;
  }

  result.isFragmented = result.isFragmented || codecState.isFragmented;
  result.videoCodec = codecState.videoCodec;
  result.audioCodec = codecState.audioCodec;
  result.isWhatsAppSafeCodec =
    !result.isFragmented &&
    result.videoCodec === 'h264' &&
    (result.audioCodec === 'aac' || result.audioCodec === 'none');

  return result;
}

/**
 * Inspects a trailing MP4 Range buffer (when `mdat` preceded `moov`) by locating the `moov` atom.
 */
export function inspectTailMoovBytes(tailBuf: Uint8Array): {
  foundMoov: boolean;
  isFragmented: boolean;
  videoCodec: Mp4VideoCodec;
  audioCodec: Mp4AudioCodec;
  isWhatsAppSafeCodec: boolean;
} {
  const out = {
    foundMoov: false,
    isFragmented: false,
    videoCodec: 'none' as Mp4VideoCodec,
    audioCodec: 'none' as Mp4AudioCodec,
    isWhatsAppSafeCodec: false
  };
  if (!tailBuf || tailBuf.byteLength < 32) return out;

  // Locate ASCII 'moov' preceded by a valid 32-bit size matching remaining buffer
  for (let i = 4; i <= tailBuf.byteLength - 24; i++) {
    if (
      tailBuf[i] === 0x6d && // m
      tailBuf[i + 1] === 0x6f && // o
      tailBuf[i + 2] === 0x6f && // o
      tailBuf[i + 3] === 0x76 // v
    ) {
      const boxStart = i - 4;
      const boxSize = readUint32BE(tailBuf, boxStart);
      if (boxSize >= 24 && boxStart + boxSize <= tailBuf.byteLength) {
        const child = parseBoxHeader(tailBuf, boxStart + 8, boxStart + boxSize);
        if (child && (child.type === 'mvhd' || child.type === 'trak' || child.type === 'iods' || child.type === 'udta' || child.type === 'mvex')) {
          const codecState = {
            isFragmented: false,
            videoCodec: 'none' as Mp4VideoCodec,
            audioCodec: 'none' as Mp4AudioCodec
          };
          scanMoovContainer(tailBuf, boxStart + 8, boxStart + boxSize, codecState, 0);
          out.foundMoov = true;
          out.isFragmented = codecState.isFragmented;
          out.videoCodec = codecState.videoCodec;
          out.audioCodec = codecState.audioCodec;
          out.isWhatsAppSafeCodec =
            !codecState.isFragmented &&
            codecState.videoCodec === 'h264' &&
            (codecState.audioCodec === 'aac' || codecState.audioCodec === 'none');
          return out;
        }
      }
    }
  }
  return out;
}

function shiftChunkOffsetsInMoov(
  moovBuf: Uint8Array,
  start: number,
  end: number,
  shiftStart: number,
  oldMoovOffset: number,
  delta: number,
  depth = 0
): boolean {
  if (depth > 8) return true;
  let offset = start;
  let count = 0;
  while (offset + 8 <= end && count < 256) {
    count++;
    const box = parseBoxHeader(moovBuf, offset, end);
    if (!box) break;
    const boxEnd = Math.min(end, offset + box.size);
    const payloadStart = offset + box.headerLen;

    if (box.type === 'moof' || box.type === 'mvex') {
      return false; // Do not touch fragmented MP4s
    } else if (box.type === 'stco') {
      if (payloadStart + 8 <= boxEnd) {
        const entryCount = readUint32BE(moovBuf, payloadStart + 4);
        let p = payloadStart + 8;
        for (let i = 0; i < entryCount && p + 4 <= boxEnd; i++, p += 4) {
          const oldVal = readUint32BE(moovBuf, p);
          if (oldVal >= shiftStart && oldVal < oldMoovOffset) {
            const newVal = oldVal + delta;
            if (newVal > 0xffffffff) return false;
            writeUint32BE(moovBuf, p, newVal);
          }
        }
      }
    } else if (box.type === 'co64') {
      if (payloadStart + 8 <= boxEnd) {
        const entryCount = readUint32BE(moovBuf, payloadStart + 4);
        let p = payloadStart + 8;
        for (let i = 0; i < entryCount && p + 8 <= boxEnd; i++, p += 8) {
          const oldVal = readUint64BE(moovBuf, p);
          if (oldVal >= shiftStart && oldVal < oldMoovOffset) {
            writeUint64BE(moovBuf, p, oldVal + delta);
          }
        }
      }
    } else if (CONTAINER_BOXES.has(box.type) && payloadStart + 8 <= boxEnd) {
      if (!shiftChunkOffsetsInMoov(moovBuf, payloadStart, boxEnd, shiftStart, oldMoovOffset, delta, depth + 1)) {
        return false;
      }
    } else if (box.type === 'meta' && payloadStart + 12 <= boxEnd) {
      if (!shiftChunkOffsetsInMoov(moovBuf, payloadStart + 4, boxEnd, shiftStart, oldMoovOffset, delta, depth + 1)) {
        return false;
      }
    }

    if (offset + box.size > end) break;
    offset += box.size;
  }
  return true;
}

/**
 * Pure-JS browser-side qt-faststart relocator using zero-copy Blob slicing (< 10ms).
 * If `mdat` precedes `moov`, moves `moov` right after `ftyp` and updates `stco`/`co64` offsets.
 */
export async function ensureFaststartMp4Blob(blob: Blob): Promise<Blob> {
  try {
    if (!blob || blob.size < 64) return blob;

    let offset = 0;
    let insertPos = -1;
    let mdatSeen = false;
    let moovBox: { offset: number; size: number; headerLen: number } | null = null;
    let boxCount = 0;

    while (offset + 8 <= blob.size && boxCount < 128) {
      boxCount++;
      const hdrBytes = new Uint8Array(
        await blob.slice(offset, Math.min(blob.size, offset + 16)).arrayBuffer()
      );
      const box = parseBoxHeader(hdrBytes, 0, blob.size - offset);
      if (!box) return blob;

      if (boxCount === 1 && box.type !== 'ftyp') {
        return blob;
      }
      if (box.type === 'ftyp') {
        insertPos = offset + box.size;
      } else if (box.type === 'moof' || box.type === 'mvex') {
        return blob;
      } else if (box.type === 'mdat') {
        mdatSeen = true;
      } else if (box.type === 'moov') {
        if (!mdatSeen) {
          // Already faststart (moov is already before mdat)
          return blob;
        }
        moovBox = { offset, size: box.size, headerLen: box.headerLen };
        break;
      }

      if (offset + box.size > blob.size) return blob;
      offset += box.size;
    }

    if (!moovBox || insertPos <= 0 || moovBox.size > 24 * 1024 * 1024) {
      return blob;
    }

    const moovBytes = new Uint8Array(
      await blob.slice(moovBox.offset, moovBox.offset + moovBox.size).arrayBuffer()
    );
    const ok = shiftChunkOffsetsInMoov(
      moovBytes,
      moovBox.headerLen,
      moovBytes.byteLength,
      insertPos,
      moovBox.offset,
      moovBox.size
    );
    if (!ok) {
      return blob;
    }

    const parts: BlobPart[] = [
      blob.slice(0, insertPos),
      moovBytes,
      blob.slice(insertPos, moovBox.offset)
    ];
    if (moovBox.offset + moovBox.size < blob.size) {
      parts.push(blob.slice(moovBox.offset + moovBox.size));
    }
    return new Blob(parts, { type: 'video/mp4' });
  } catch {
    return blob;
  }
}
