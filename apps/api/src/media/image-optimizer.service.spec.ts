import sharp from 'sharp';

import { assertBrandMediaShape } from './brand-media-shape';
import { MEDIA_FOLDER, resolveMediaFolder } from './media-folders.config';
import {
  EvidenceImageRejectionError,
  ImageOptimizerService,
  neutralizeEvidenceImage,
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

  /**
   * #1861 (founder call 2026-08-15) — member evidence is decode + re-encode,
   * the deliberate inverse of optimizeUpload's two safety valves:
   * evidence is NOT byte-identical (it is re-encoded WebP q100), and a decode
   * failure REJECTS the file instead of storing the original. The admin must
   * never receive a byte the member sent.
   */
  describe('neutralizeEvidenceImage (#1861)', () => {
    it('given a valid jpeg > then returns a NEW re-encoded webp file, leaving the input untouched', async () => {
      const jpeg = await sharp(await makePng(640, 480))
        .jpeg({ quality: 90 })
        .toBuffer();
      const file = asUpload(jpeg, 'receipt.jpg', 'image/jpeg');

      const neutralized = await neutralizeEvidenceImage(file);

      expect(neutralized).not.toBe(file);
      expect(neutralized.mimetype).toBe('image/webp');
      expect(neutralized.originalname).toBe('receipt.webp');
      expect(neutralized.buffer.equals(jpeg)).toBe(false);
      expect(neutralized.size).toBe(neutralized.buffer.length);
      // Input object is not mutated — the caller may still hold it.
      expect(file.mimetype).toBe('image/jpeg');
      expect(file.buffer).toBe(jpeg);
      const meta = await sharp(neutralized.buffer).metadata();
      expect(meta.format).toBe('webp');
      // Receipts need every pixel readable: no resize, ever.
      expect(meta.width).toBe(640);
      expect(meta.height).toBe(480);
    });

    it('given a wide png with alpha > then keeps full dimensions and transparency (no display-folder width cap)', async () => {
      const png = await makePng(2200, 40, true);
      const file = asUpload(png, 'long-receipt.png', 'image/png');

      const neutralized = await neutralizeEvidenceImage(file);

      const meta = await sharp(neutralized.buffer).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(2200);
      expect(meta.hasAlpha).toBe(true);
    });

    it('given a webp input > then still re-encodes: stored bytes are never the member bytes', async () => {
      const memberWebp = await sharp(await makePng(320, 240))
        .webp({ quality: 50 })
        .toBuffer();
      const file = asUpload(memberWebp, 'shot.webp', 'image/webp');

      const neutralized = await neutralizeEvidenceImage(file);

      expect(neutralized.mimetype).toBe('image/webp');
      expect(neutralized.buffer.equals(memberWebp)).toBe(false);
    });

    it('given text bytes labelled image/jpeg > then rejects on the magic-byte check with the mime_mismatch kind, naming the file', async () => {
      const file = asUpload(
        Buffer.from('<script>alert(1)</script>'),
        'payload.jpg',
        'image/jpeg',
      );

      await expect(neutralizeEvidenceImage(file)).rejects.toThrow(
        EvidenceImageRejectionError,
      );
      await expect(neutralizeEvidenceImage(file)).rejects.toThrow(
        /payload\.jpg/,
      );
      // #1861 slice 3 — the stable kind the service forwards to the client.
      await expect(neutralizeEvidenceImage(file)).rejects.toMatchObject({
        fileName: 'payload.jpg',
        kind: 'mime_mismatch',
      });
    });

    it('given jpeg bytes labelled image/png > then rejects the cross-format mismatch too', async () => {
      const jpeg = await sharp(await makePng(32, 32))
        .jpeg()
        .toBuffer();
      const file = asUpload(jpeg, 'mislabeled.png', 'image/png');

      await expect(neutralizeEvidenceImage(file)).rejects.toThrow(
        EvidenceImageRejectionError,
      );
      await expect(neutralizeEvidenceImage(file)).rejects.toMatchObject({
        kind: 'mime_mismatch',
      });
    });

    it('given jpeg bytes labelled image/heic > then rejects: the label is not proof', async () => {
      const jpeg = await sharp(await makePng(32, 32))
        .jpeg()
        .toBuffer();
      const file = asUpload(jpeg, 'fake.heic', 'image/heic');

      await expect(neutralizeEvidenceImage(file)).rejects.toThrow(
        EvidenceImageRejectionError,
      );
    });

    /*
     * #1861 slice 3 (founder-accepted 2026-08-15) — HEIC is OFF the allowlist,
     * and the magic-byte table agrees: even GENUINE HEIC bytes under their
     * honest label are a mime_mismatch now, because the deployed prebuilt
     * sharp/libvips cannot decode HEVC-compressed HEIC and an accepted-then-
     * undecodable iPhone receipt would bounce the whole claim. Restore this as
     * an accepted format when the native picker (HEIC→JPEG on pick) ships.
     */
    it('given real HEIC ftyp bytes labelled image/heic > then rejects as mime_mismatch while HEIC is off the allowlist', async () => {
      const heic = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x18]),
        Buffer.from('ftypheic', 'ascii'),
        Buffer.alloc(16),
      ]);
      const file = asUpload(heic, 'iphone-receipt.heic', 'image/heic');

      await expect(neutralizeEvidenceImage(file)).rejects.toMatchObject({
        fileName: 'iphone-receipt.heic',
        kind: 'mime_mismatch',
      });
    });

    it('given a valid png header on an undecodable body > then rejects with the unreadable kind instead of storing the original', async () => {
      const pngMagic = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const file = asUpload(
        Buffer.concat([pngMagic, Buffer.from('garbage-after-the-header')]),
        'corrupt.png',
        'image/png',
      );

      await expect(neutralizeEvidenceImage(file)).rejects.toThrow(
        EvidenceImageRejectionError,
      );
      await expect(neutralizeEvidenceImage(file)).rejects.toThrow(
        /corrupt\.png/,
      );
      await expect(neutralizeEvidenceImage(file)).rejects.toMatchObject({
        kind: 'unreadable',
      });
    });

    it('given a file with no readable bytes > then rejects with the unreadable kind instead of passing an empty object to storage', async () => {
      const file = asUpload(Buffer.alloc(0), 'empty.png', 'image/png');

      await expect(neutralizeEvidenceImage(file)).rejects.toThrow(
        EvidenceImageRejectionError,
      );
      await expect(neutralizeEvidenceImage(file)).rejects.toMatchObject({
        kind: 'unreadable',
      });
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
