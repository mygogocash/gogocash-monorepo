import sharp from 'sharp';

import { assertBrandMediaShape } from './brand-media-shape';
import { MEDIA_FOLDER, resolveMediaFolder } from './media-folders.config';
import {
  ImageOptimizerService,
  resolveMaxImageWidth,
  resolveWebpOptions,
  resolveWebpQuality,
} from './image-optimizer.service';

/**
 * Synthesize a real PNG of the given size. Seeded LCG noise: deterministic,
 * but PNG-hostile (incompressible losslessly) the way photos are — so lossy
 * WebP re-encoding genuinely shrinks it, like real banner uploads.
 */
async function makePng(
  width: number,
  height: number,
  withAlpha = false,
): Promise<Buffer> {
  const channels = withAlpha ? 4 : 3;
  const raw = Buffer.alloc(width * height * channels);
  let seed = 42;
  for (let i = 0; i < raw.length; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    raw[i] = seed >>> 24;
  }
  return sharp(raw, { raw: { width, height, channels } }).png().toBuffer();
}

function asUpload(
  buffer: Buffer,
  originalname: string,
  mimetype: string,
): Express.Multer.File {
  return {
    buffer,
    mimetype,
    originalname,
    size: buffer.length,
  } as Express.Multer.File;
}

describe('ImageOptimizerService', () => {
  const service = new ImageOptimizerService();

  it('optimizeUpload > given an oversized banner png > then resizes to the folder max width and re-encodes as webp', async () => {
    const original = await makePng(2400, 1350);
    const file = asUpload(original, 'hero.png', 'image/png');

    const optimized = await service.optimizeUpload(
      file,
      MEDIA_FOLDER.BANNER_HOME,
    );

    expect(optimized.mimetype).toBe('image/webp');
    expect(optimized.originalname).toBe('hero.webp');
    expect(optimized.buffer.length).toBeLessThan(original.length);
    const meta = await sharp(optimized.buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(resolveMaxImageWidth(MEDIA_FOLDER.BANNER_HOME));
  });

  it('optimizeUpload > given a wide brand hero > then keeps the retina width and high-fidelity encode', async () => {
    const original = await makePng(3840, 1312);

    const brandBanner = await service.optimizeUpload(
      asUpload(original, 'hero.png', 'image/png'),
      MEDIA_FOLDER.BRAND_BANNERS,
    );
    const homeBanner = await service.optimizeUpload(
      asUpload(original, 'hero.png', 'image/png'),
      MEDIA_FOLDER.BANNER_HOME,
    );

    const brandMeta = await sharp(brandBanner.buffer).metadata();
    const homeMeta = await sharp(homeBanner.buffer).metadata();
    expect(brandMeta.width).toBe(2560);
    expect(homeMeta.width).toBe(1920);
    expect(brandBanner.buffer.length).toBeGreaterThan(homeBanner.buffer.length);
    // The high-fidelity result still clears the size guard.
    expect(brandBanner.buffer.length).toBeLessThan(original.length);
  });

  it('optimizeUpload > given a small logo with alpha > then keeps dimensions (no upscale) and preserves transparency', async () => {
    const original = await makePng(300, 300, true);
    const file = asUpload(original, 'logo.png', 'image/png');

    const optimized = await service.optimizeUpload(file, MEDIA_FOLDER.BRANDS);

    const meta = await sharp(optimized.buffer).metadata();
    expect(meta.width).toBe(300);
    expect(meta.hasAlpha).toBe(true);
    expect(optimized.mimetype).toBe('image/webp');
  });

  it('brand logo contract > rejects a wide image instead of silently storing it as a card logo', async () => {
    const wide = asUpload(await makePng(1200, 410), 'cover.png', 'image/png');

    await expect(
      assertBrandMediaShape(wide, MEDIA_FOLDER.BRANDS),
    ).rejects.toThrow('Brand logo must be square (1:1); received 1200x410');
  });

  it('brand logo contract > rejects a square source that is too small for a crisp card', async () => {
    const tiny = asUpload(await makePng(96, 96), 'tiny.png', 'image/png');

    await expect(
      assertBrandMediaShape(tiny, MEDIA_FOLDER.BRANDS),
    ).rejects.toThrow('Brand logo must be at least 144x144; received 96x96');
  });

  it('brand banner contract > accepts proportional retina artwork and rejects a 16:9 cover', async () => {
    const retina = asUpload(await makePng(2400, 820), 'hero.png', 'image/png');
    const widescreen = asUpload(
      await makePng(1600, 900),
      'widescreen.png',
      'image/png',
    );

    await expect(
      assertBrandMediaShape(retina, MEDIA_FOLDER.BRAND_BANNERS),
    ).resolves.toBeUndefined();
    await expect(
      assertBrandMediaShape(widescreen, MEDIA_FOLDER.BRAND_BANNERS),
    ).rejects.toThrow(
      'Brand banner must use the 1200:410 wide aspect ratio; received 1600x900',
    );
  });

  it('brand banner contract > rejects low-resolution artwork even at the correct ratio', async () => {
    const small = asUpload(
      await makePng(600, 205),
      'small-hero.png',
      'image/png',
    );

    await expect(
      assertBrandMediaShape(small, MEDIA_FOLDER.BRAND_BANNERS),
    ).rejects.toThrow(
      'Brand banner must be at least 1200x410; received 600x205',
    );
  });

  it('optimizeUpload > given a jpeg photo > then converts to webp under the folder cap', async () => {
    const originalPng = await makePng(2000, 1000);
    const originalJpeg = await sharp(originalPng)
      .jpeg({ quality: 95 })
      .toBuffer();
    const file = asUpload(originalJpeg, 'photo.JPG', 'image/jpeg');

    const optimized = await service.optimizeUpload(
      file,
      MEDIA_FOLDER.BANNER_HOME,
    );

    expect(optimized.mimetype).toBe('image/webp');
    expect(optimized.originalname).toBe('photo.webp');
    const meta = await sharp(optimized.buffer).metadata();
    expect(meta.width).toBeLessThanOrEqual(
      resolveMaxImageWidth(MEDIA_FOLDER.BANNER_HOME),
    );
  });

  it('optimizeUpload > given non-optimizable content types > then passes them through untouched', async () => {
    const svg = asUpload(Buffer.from('<svg/>'), 'icon.svg', 'image/svg+xml');
    const gif = asUpload(Buffer.from('GIF89a'), 'anim.gif', 'image/gif');
    const pdf = asUpload(Buffer.from('%PDF-1.4'), 'doc.pdf', 'application/pdf');

    for (const file of [svg, gif, pdf]) {
      const result = await service.optimizeUpload(
        file,
        MEDIA_FOLDER.CATEGORIES,
      );
      expect(result).toBe(file);
    }
  });

  it('optimizeUpload > given a private evidence folder > then never rewrites the original (proof documents)', async () => {
    const original = await makePng(2400, 1350);
    const file = asUpload(original, 'slip.png', 'image/png');

    const result = await service.optimizeUpload(
      file,
      MEDIA_FOLDER.WITHDRAW_SLIPS,
    );

    expect(result).toBe(file);
  });

  it('optimizeUpload > given a corrupt buffer claiming to be an image > then falls back to the original instead of failing the upload', async () => {
    const file = asUpload(
      Buffer.from('definitely-not-a-png'),
      'broken.png',
      'image/png',
    );

    const result = await service.optimizeUpload(file, MEDIA_FOLDER.BANNER_HOME);

    expect(result).toBe(file);
  });

  it('resolveMaxImageWidth > pins the per-folder caps', () => {
    expect(resolveMaxImageWidth(MEDIA_FOLDER.BANNER_HOME)).toBe(1920);
    expect(resolveMaxImageWidth(MEDIA_FOLDER.BRANDS)).toBe(1024);
    expect(resolveMaxImageWidth(MEDIA_FOLDER.CATEGORIES)).toBe(512);
    expect(resolveMaxImageWidth(MEDIA_FOLDER.PROFILE_AVATARS)).toBe(512);
    expect(resolveMaxImageWidth(MEDIA_FOLDER.QUESTS)).toBe(1920);
  });

  /**
   * #493 — brand banners were downsampled to the 1024px `brands` cap because the wide
   * hero and the square logo shared one folder. A 2400-3840px banner lost 2.3-3.75x of
   * its linear resolution on upload and the original was never retained, so the loss is
   * permanent. Wide hero art gets its own 2560px retina cap; the logo cap stays
   * 1024 because logos render at <=320px and raising it would inflate every card image.
   */
  it('brand banners > given the wide hero folder > then it keeps a retina-specific cap without inflating logos', () => {
    expect(MEDIA_FOLDER.BRAND_BANNERS).toBe('brand-banners');
    expect(resolveMaxImageWidth(MEDIA_FOLDER.BRAND_BANNERS)).toBe(2560);
    expect(resolveMaxImageWidth(MEDIA_FOLDER.BANNER_HOME)).toBe(1920);
    expect(resolveMaxImageWidth(MEDIA_FOLDER.BRANDS)).toBe(1024);
  });

  /**
   * Brand art has hard edges and transparent typography that visibly soften at the
   * generic q82 tier. Logos and heroes use q100 with full alpha/chroma detail while
   * unrelated folders keep the lean default.
   */
  it('brand media > given the per-folder webp options > then logos and heroes use the high-fidelity tier', () => {
    expect(resolveWebpQuality(MEDIA_FOLDER.BRAND_BANNERS)).toBe(100);
    expect(resolveWebpQuality(MEDIA_FOLDER.BRANDS)).toBe(100);
    expect(resolveWebpQuality(MEDIA_FOLDER.CATEGORIES)).toBe(82);
    expect(resolveWebpQuality(MEDIA_FOLDER.BANNER_HOME)).toBe(82);
    expect(resolveWebpOptions(MEDIA_FOLDER.BRANDS)).toEqual({
      quality: 100,
      alphaQuality: 100,
      effort: 5,
      smartSubsample: true,
    });
    expect(resolveWebpOptions(MEDIA_FOLDER.BANNER_HOME)).toEqual({
      quality: 82,
    });
  });

  it('brand banners > given the env prefix map > then the new folder is overridable like every other', () => {
    // resolveMediaFolder reverse-looks-up by value, so a folder with no GCS_MEDIA_PREFIX_*
    // entry silently loses env overrides. Nothing else enforces the pairing.
    expect(resolveMediaFolder(MEDIA_FOLDER.BRAND_BANNERS)).toBe(
      'brand-banners',
    );
    process.env.GCS_MEDIA_PREFIX_BRAND_BANNERS = 'custom-brand-banners';
    try {
      expect(resolveMediaFolder(MEDIA_FOLDER.BRAND_BANNERS)).toBe(
        'custom-brand-banners',
      );
    } finally {
      delete process.env.GCS_MEDIA_PREFIX_BRAND_BANNERS;
    }
  });
});
