import { deflateSync } from 'zlib';

import { QUEST_BANNER_FIELDS, QuestBannerKey } from './quest-media.validation';

/**
 * Correctly-shaped banner bytes for tests.
 *
 * Quest banners are validated for shape and minimum size since 1 Sep 2026, so
 * the 1x1 PNG the specs used to share is now rejected by every slot. Tests
 * that are about something else — the media write saga, the replay hash, the
 * quest name — should not have to care, so they ask for a slot's image and get
 * one that passes.
 *
 * Built by hand rather than with sharp so it stays SYNCHRONOUS: the specs
 * assemble their multipart fixtures inline, and making that async would mean
 * rewriting dozens of unrelated tests. A solid-colour image compresses to a
 * few hundred bytes at any size, so this is cheap even at 1920x1080.
 */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = -1;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

/** A valid solid-colour PNG of exactly these dimensions. */
function pngOfSize(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  // 10..12 stay zero: deflate compression, adaptive filtering, no interlace.

  // Each scanline is a filter byte followed by RGB triples. Filter 0 (none)
  // keeps the raw bytes readable and compresses to almost nothing when every
  // pixel is identical.
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    raw.fill(0x1e, y * stride + 1, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const cache = new Map<string, Buffer>();

/** The image a given slot expects, generated once and reused. */
export function questBannerImageBytes(key: QuestBannerKey | string): Buffer {
  const slot = QUEST_BANNER_FIELDS.find((field) => field.key === key);
  if (!slot) {
    throw new Error(`No quest banner slot named ${key}`);
  }
  const cacheKey = `${slot.width}x${slot.height}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const bytes = pngOfSize(slot.width, slot.height);
  cache.set(cacheKey, bytes);
  return bytes;
}
