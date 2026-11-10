import { crc32 } from "node:zlib";

/**
 * A real PNG, built from bytes at run time (#5710 E4): the signature, an IHDR
 * with a real size, a text chunk for padding and IEND, each with its checksum.
 * It passes the contract's `checkProblemReportScreenshot` (the same check the
 * API runs), and no picture and no base64 is ever written as a literal, so
 * nothing here can be taken for a secret by a scanner.
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * A PNG of `width` x `height` pixels in its header, padded to `totalBytes`
 * when that is more than the smallest PNG (45 bytes).
 */
export function makePng(
  options: { width?: number; height?: number; totalBytes?: number } = {},
): Buffer {
  const { width = 1280, height = 720, totalBytes = 0 } = options;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const head = Buffer.concat([SIGNATURE, chunk("IHDR", ihdr)]);
  const end = chunk("IEND", Buffer.alloc(0));
  const padding = totalBytes - head.length - end.length - 12;
  if (padding <= 0) return Buffer.concat([head, end]);
  const filler = Buffer.alloc(padding);
  // Varied bytes, so the base64 reads like a picture and not one repeated letter.
  for (let i = 0; i < padding; i += 1)
    filler[i] = 0x30 + ((i * 7 + (i >> 5)) % 74);
  return Buffer.concat([head, chunk("tEXt", filler), end]);
}

/** The same PNG as the `data:image/png;base64,` address the API takes. */
export function pngDataUrl(
  options: { width?: number; height?: number; totalBytes?: number } = {},
): string {
  return `data:image/png;base64,${makePng(options).toString("base64")}`;
}
