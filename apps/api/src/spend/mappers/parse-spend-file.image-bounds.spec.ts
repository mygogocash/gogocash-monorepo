import { crc32, deflateSync } from 'node:zlib';

import sharp from 'sharp';

jest.mock('jsqr', () => ({ __esModule: true, default: jest.fn(() => null) }));

import jsQR from 'jsqr';

import { parseSpendUpload, prepareSlipForOcr } from './parse-spend-file';

const jsQrMock = jsQR as unknown as jest.Mock;

/**
 * Slip images are bounded before any full decode: an input pixel cap, then a
 * resize that fits BOTH edges inside 1600 px. Fixtures are generated in-test —
 * a 1-bit greyscale PNG compresses to a few KB however many pixels it claims.
 */
function blackPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(typed) >>> 0, 0);
    return Buffer.concat([length, typed, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1; // bit depth
  header[9] = 0; // greyscale
  const rowBytes = 1 + Math.ceil(width / 8);
  const pixels = deflateSync(Buffer.alloc(rowBytes * height), { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('slip image bounds', () => {
  const previousOcr = process.env.SPEND_OCR_ENABLED;

  beforeEach(() => {
    jsQrMock.mockClear();
    // Keep the OCR engine out of these tests; the QR path is what is measured.
    process.env.SPEND_OCR_ENABLED = '0';
  });

  afterAll(() => {
    if (previousOcr === undefined) delete process.env.SPEND_OCR_ENABLED;
    else process.env.SPEND_OCR_ENABLED = previousOcr;
  });

  it('scans a tall slip at no more than 1600 px on its long edge', async () => {
    const result = await parseSpendUpload(blackPng(1000, 4000), 'slip.png');

    expect(result).toEqual({ ok: false, error_code: 'SLIP_NO_QR' });
    expect(jsQrMock).toHaveBeenCalledTimes(1);
    const [, width, height] = jsQrMock.mock.calls[0] as [
      unknown,
      number,
      number,
    ];
    expect(width).toBe(400);
    expect(height).toBe(1600);
  });

  it('does not enlarge a small slip before scanning it', async () => {
    await parseSpendUpload(blackPng(800, 600), 'slip.png');

    const [, width, height] = jsQrMock.mock.calls[0] as [
      unknown,
      number,
      number,
    ];
    expect([width, height]).toEqual([800, 600]);
  });

  it('refuses to decode a slip over the input pixel cap', async () => {
    // 45 million pixels in a few KB.
    const bomb = blackPng(9000, 5000);
    expect(bomb.length).toBeLessThan(64 * 1024);

    const result = await parseSpendUpload(bomb, 'slip.png');

    expect(result).toEqual({ ok: false, error_code: 'SLIP_NO_QR' });
    expect(jsQrMock).not.toHaveBeenCalled();
  }, 30_000);

  it('scans a full-resolution 50 MP phone JPEG instead of refusing it', async () => {
    // 8160 x 6120 = 49.9M px: over the PNG/WebP cap, but JPEG decodes shrink
    // on load, so phone-camera photos keep working.
    const photo = await sharp({
      create: {
        width: 8160,
        height: 6120,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .jpeg({ quality: 40 })
      .toBuffer();

    const result = await parseSpendUpload(photo, 'slip.jpg');

    expect(result).toEqual({ ok: false, error_code: 'SLIP_NO_QR' });
    expect(jsQrMock).toHaveBeenCalledTimes(1);
    const [, width, height] = jsQrMock.mock.calls[0] as [
      unknown,
      number,
      number,
    ];
    expect(Math.max(width, height)).toBe(1600);
  }, 60_000);

  it('prepares a tall slip for OCR inside a 1600 px box', async () => {
    const prepared = await prepareSlipForOcr(blackPng(1000, 4000));
    const meta = await sharp(prepared).metadata();

    expect(meta.width).toBe(400);
    expect(meta.height).toBe(1600);
  });

  it('refuses to prepare a slip over the input pixel cap for OCR', async () => {
    await expect(prepareSlipForOcr(blackPng(9000, 5000))).rejects.toThrow(
      /pixel limit/i,
    );
  }, 30_000);
});
