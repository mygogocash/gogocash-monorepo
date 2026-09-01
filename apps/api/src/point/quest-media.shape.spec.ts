import sharp from 'sharp';

import { validateQuestBannerFiles } from './quest-media.validation';

/**
 * Quest banner SHAPE rules, decided by the operator on 1 September 2026.
 *
 * Until now nothing checked dimensions at all: the registry carried an
 * intended size, the admin printed it beside the upload box, and the API
 * accepted whatever arrived. A banner uploaded at the wrong shape reached
 * customers stretched or cropped, and the only signal was someone noticing.
 *
 * The rule the operator asked for:
 *   - the main banner's target is 1920x1080 (it was documented as 1200x675,
 *     which is the same 16:9 shape at a size no longer worth shipping);
 *   - BIGGER is fine — an operator exporting at 2x should not be blocked;
 *   - the SHAPE is not negotiable, because a different ratio is what actually
 *     breaks the customer screen;
 *   - and nothing over 8 MB, so a quest save is not carrying 40 MB of art.
 *
 * Enforced on the SERVER. A browser-only gate would be the one an operator
 * cannot bypass in the admin and the one nothing else honours.
 */
jest.setTimeout(30_000);

const png = async (width: number, height: number): Promise<Buffer> =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 20, g: 30, b: 40 },
    },
  })
    .png()
    .toBuffer();

const upload = (buffer: Buffer, name = 'banner.png'): Express.Multer.File =>
  ({
    fieldname: 'banner_en',
    originalname: name,
    encoding: '7bit',
    mimetype: 'image/png',
    size: buffer.length,
    buffer,
  }) as Express.Multer.File;

/** Only the slot under test is supplied, so the complete-set rule stays out of the way. */
const partialSet = (key: string, file: Express.Multer.File) =>
  validateQuestBannerFiles({ [key]: [file] } as never, false);

describe('quest banner shape', () => {
  it('given the main banner at its target size > then it is accepted', async () => {
    await expect(
      partialSet('banner_en', upload(await png(1920, 1080))),
    ).resolves.toBeDefined();
  });

  it('given a larger main banner at the same 16:9 shape > then it is accepted', async () => {
    // An operator exporting at 2x is doing the right thing, not the wrong one.
    await expect(
      partialSet('banner_en', upload(await png(3840, 2160))),
    ).resolves.toBeDefined();
  });

  it('given the old 1200x675 main banner > then it is refused as too small', async () => {
    // Correct shape, but below the new target. Named explicitly because every
    // banner stored before today is this size. The width floor is what catches
    // it, so the message names the width rather than the full target — which is
    // the more actionable of the two.
    await expect(
      partialSet('banner_en', upload(await png(1200, 675))),
    ).rejects.toThrow(/at least 1920 pixels wide/);
  });

  it('given a main banner of the wrong shape > then it is refused', async () => {
    await expect(
      partialSet('banner_en', upload(await png(1920, 1920))),
    ).rejects.toThrow(/shape|ratio/i);
  });

  it('given a wrong shape > then the message says what to do, not what failed', async () => {
    await expect(
      partialSet('banner_en', upload(await png(2000, 1000))),
    ).rejects.toThrow(/Banner EN/);
  });

  it('given a sub banner at its own target > then it is accepted', async () => {
    await expect(
      partialSet('sub_banner_en', upload(await png(1216, 930))),
    ).resolves.toBeDefined();
  });

  it('given the optional right sub banner at its target > then it is accepted', async () => {
    await expect(
      partialSet('sub_banner_right_en', upload(await png(484, 320))),
    ).resolves.toBeDefined();
  });

  /**
   * Export tools round. 1921x1080 is the same banner as 1920x1080 to every
   * human looking at it, and refusing it would teach operators to fight the
   * form rather than trust it.
   */
  it('given a one-pixel rounding difference > then it is still accepted', async () => {
    await expect(
      partialSet('banner_en', upload(await png(1921, 1080))),
    ).resolves.toBeDefined();
  });
});

describe('quest banner size limit', () => {
  it('given a banner over 8 MB > then it is refused with the limit named', async () => {
    // Correct shape and comfortably above the minimum, so only the byte cap
    // can be what rejects it.
    const heavy = Buffer.concat([
      await png(1920, 1080),
      Buffer.alloc(8 * 1024 * 1024),
    ]);
    await expect(partialSet('banner_en', upload(heavy))).rejects.toThrow(
      /8 MB/,
    );
  });

  it('given a banner under 8 MB > then the size is no obstacle', async () => {
    await expect(
      partialSet('banner_en', upload(await png(1920, 1080))),
    ).resolves.toBeDefined();
  });
});

/**
 * The sub banners are CARDS that size to their own artwork, not fixed frames.
 * A taller "how to earn" explainer is a legitimate design, so height follows
 * the picture — the customer screen measures the image and lays out to it.
 *
 * Width is still a floor, exactly as the main banner: a narrow upload is
 * upscaled by the layout and looks soft on every phone.
 *
 * Height is capped at 3x the width (chosen with the operator, 1 Sep 2026).
 * "Any height" with no ceiling means one wrong export renders as a
 * screen-height ribbon and nothing stops it.
 */
describe('sub banner flexible height', () => {
  it.each([
    ['sub_banner_en', 1216, 930],
    ['sub_banner_right_en', 484, 320],
  ])(
    'given %s taller than its slot > then it is accepted',
    async (key, width, height) => {
      await expect(
        partialSet(key, upload(await png(width, height * 2))),
      ).resolves.toBeDefined();
    },
  );

  it.each([
    ['sub_banner_en', 1216],
    ['sub_banner_right_en', 484],
  ])(
    'given %s shorter than its slot > then that is accepted too',
    async (key, width) => {
      // Flexible means flexible. A short card is a design decision, and the
      // screen renders it at the height it actually is.
      await expect(
        partialSet(key, upload(await png(width, 200))),
      ).resolves.toBeDefined();
    },
  );

  it('given a sub banner at the main banner shape > then it is now fine', async () => {
    // 1920x1080 is wider than the 1216 floor and well inside the height cap.
    // Under the fixed-shape rule this was refused; a card has no shape to hold.
    await expect(
      partialSet('sub_banner_en', upload(await png(1920, 1080))),
    ).resolves.toBeDefined();
  });

  it('given a sub banner narrower than its slot > then it is refused', async () => {
    await expect(
      partialSet('sub_banner_en', upload(await png(800, 930))),
    ).rejects.toThrow(/1216/);
  });

  it('given a sub banner taller than three times its width > then it is refused', async () => {
    await expect(
      partialSet('sub_banner_en', upload(await png(1216, 1216 * 3 + 10))),
    ).rejects.toThrow(/tall/i);
  });

  it('given a sub banner at exactly three times its width > then it is accepted', async () => {
    await expect(
      partialSet('sub_banner_en', upload(await png(1216, 1216 * 3))),
    ).resolves.toBeDefined();
  });

  it('given the main banner > then its shape is still fixed', async () => {
    // The hero is a frame, not a card. Flexible height must not leak into it.
    await expect(
      partialSet('banner_en', upload(await png(1920, 2400))),
    ).rejects.toThrow(/shape/i);
  });
});
