import { BadRequestException } from '@nestjs/common';

import { questBannerImageBytes } from './quest-banner-image.fixture';
import {
  QUEST_BANNER_FIELDS,
  validateQuestBannerFiles,
} from './quest-media.validation';

/**
 * Banners are validated for shape and minimum size, so a fixture must be the
 * size its slot expects. Asking the shared fixture for the slot's image keeps
 * these tests about the SELECTION rules they exist for rather than about
 * pixels — and means a future dimension change does not touch this file.
 */
function image(
  name: string,
  buffer = questBannerImageBytes(name),
): Express.Multer.File {
  return {
    fieldname: name,
    originalname: `${name}.png`,
    encoding: '7bit',
    mimetype: 'image/png',
    size: buffer.length,
    buffer,
  } as Express.Multer.File;
}

describe('validateQuestBannerFiles', () => {
  it('rejects a new quest missing any multipart banner before downstream work can begin', async () => {
    const files = Object.fromEntries(
      QUEST_BANNER_FIELDS.slice(0, 3).map(({ key }) => [key, [image(key)]]),
    );

    await expect(validateQuestBannerFiles(files, true)).rejects.toEqual(
      expect.objectContaining<Partial<BadRequestException>>({
        message:
          'All four quest banners are required when creating a quest: Sub banner TH.',
      }),
    );
  });

  it('rejects a spoofed image with a field-specific error', async () => {
    const files = Object.fromEntries(
      QUEST_BANNER_FIELDS.map(({ key }) => [key, [image(key)]]),
    );
    files.banner_th = [image('banner_th', Buffer.from('not an image'))];

    await expect(validateQuestBannerFiles(files, true)).rejects.toMatchObject({
      message:
        "Banner TH isn't a picture we can use. Save it as PNG, JPG or WebP.",
    });
  });

  it('given a create with every required banner and no right sub banner > then it resolves', async () => {
    const files = Object.fromEntries(
      QUEST_BANNER_FIELDS.filter(({ required }) => required).map(({ key }) => [
        key,
        [image(key)],
      ]),
    );

    const selected = await validateQuestBannerFiles(files, true);

    expect([...selected.keys()]).toEqual([
      'banner_en',
      'banner_th',
      'sub_banner_en',
      'sub_banner_th',
    ]);
  });

  it('given a missing required banner > then the message names only the required set', async () => {
    const files = Object.fromEntries(
      QUEST_BANNER_FIELDS.filter(({ required }) => required)
        .slice(0, 3)
        .map(({ key }) => [key, [image(key)]]),
    );

    await expect(validateQuestBannerFiles(files, true)).rejects.toMatchObject({
      message:
        'All four quest banners are required when creating a quest: Sub banner TH.',
    });
  });

  it('given an optional right sub banner > then it is accepted alongside the required set', async () => {
    const files = Object.fromEntries(
      QUEST_BANNER_FIELDS.map(({ key }) => [key, [image(key)]]),
    );

    const selected = await validateQuestBannerFiles(files, true);

    expect(selected.get('sub_banner_right_en')).toBe(
      files.sub_banner_right_en[0],
    );
    expect(selected.get('sub_banner_right_th')).toBe(
      files.sub_banner_right_th[0],
    );
  });

  it('returns exactly one genuine file per selected multipart field', async () => {
    const files = Object.fromEntries(
      QUEST_BANNER_FIELDS.map(({ key }) => [key, [image(key)]]),
    );

    const selected = await validateQuestBannerFiles(files, true);

    expect([...selected.keys()]).toEqual([
      'banner_en',
      'banner_th',
      'sub_banner_en',
      'sub_banner_th',
      'sub_banner_right_en',
      'sub_banner_right_th',
      'card_banner_en',
      'card_banner_th',
    ]);
    expect(selected.get('banner_en')).toBe(files.banner_en[0]);
  });
});
