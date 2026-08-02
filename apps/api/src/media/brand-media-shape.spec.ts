import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

import { assertBrandMediaShape } from './brand-media-shape';
import { MEDIA_FOLDER } from './media-folders.config';

async function makePng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 20, g: 40, b: 80 },
    },
  })
    .png()
    .toBuffer();
}

function asUpload(
  buffer: Buffer | undefined,
  originalname: string,
): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype: 'image/png',
    size: buffer?.byteLength ?? 0,
    buffer: buffer as Buffer,
    destination: '',
    filename: originalname,
    path: '',
    stream: undefined as never,
  };
}

describe('assertBrandMediaShape', () => {
  it('given a non-brand folder > then skips the square/wide contract', async () => {
    const wide = asUpload(await makePng(1600, 900), 'hero.png');

    await expect(
      assertBrandMediaShape(wide, MEDIA_FOLDER.BANNER_HOME),
    ).resolves.toBeUndefined();
  });

  it('given missing image bytes > then fails closed before sharp reads', async () => {
    const empty = asUpload(undefined, 'missing.png');

    await expect(
      assertBrandMediaShape(empty, MEDIA_FOLDER.BRANDS),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      assertBrandMediaShape(empty, MEDIA_FOLDER.BRANDS),
    ).rejects.toThrow('Brand media upload is missing image bytes');
  });

  it('given garbage bytes > then rejects as an invalid image', async () => {
    const garbage = asUpload(Buffer.from('not-an-image'), 'broken.png');

    await expect(
      assertBrandMediaShape(garbage, MEDIA_FOLDER.BRAND_BANNERS),
    ).rejects.toThrow('Brand media must be a valid image');
  });

  it('given a square logo at the minimum edge > then accepts it', async () => {
    const logo = asUpload(await makePng(144, 144), 'logo.png');

    await expect(
      assertBrandMediaShape(logo, MEDIA_FOLDER.BRANDS),
    ).resolves.toBeUndefined();
  });

  it('given a banner within the 2% ratio tolerance > then accepts it', async () => {
    // 1200:410 ≈ 2.9268; 1224x418 ≈ 2.9282 (well inside 2%).
    const banner = asUpload(await makePng(1224, 418), 'banner.png');

    await expect(
      assertBrandMediaShape(banner, MEDIA_FOLDER.BRAND_BANNERS),
    ).resolves.toBeUndefined();
  });
});
