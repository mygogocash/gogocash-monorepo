import { model } from 'mongoose';

import {
  MEDIA_FOLDER,
  POLICY_MEDIA_WRITE_FOLDERS,
} from 'src/media/media-folders.config';

import { PolicyMediaWritePlanSchema } from './policy-media-write-command.schema';

// #706 — the durable write-command `folder` enum must accept every folder the
// media writer emits. #493 added `brand-banners` for wide hero art but the enum
// still only allowed ['brands','categories'], so banner Save failed Mongoose
// validation before the R2 upload.
describe('PolicyMediaWritePlan.folder enum (#706)', () => {
  // Throwaway model (unique name) so validate() exercises the real enum
  // validator without touching a DB.
  const PlanModel = model(
    'PolicyMediaWritePlan706Spec',
    PolicyMediaWritePlanSchema,
  );
  const validAsset = {
    provider: 'r2',
    ownership: 'command-owned',
    url: 'https://r2.example/brand-banners/x.png',
  };

  async function folderError(folder: string): Promise<unknown> {
    const doc = new PlanModel({
      role: 'banner',
      folder,
      asset: validAsset,
      upload_state: 'planned',
    });
    try {
      await doc.validate();
      return undefined;
    } catch (err) {
      return (err as { errors?: Record<string, unknown> })?.errors?.folder;
    }
  }

  it('derives the enum from POLICY_MEDIA_WRITE_FOLDERS and includes brand-banners', () => {
    const folderPath = PolicyMediaWritePlanSchema.path('folder') as unknown as {
      enumValues: string[];
    };
    expect(folderPath.enumValues).toEqual([...POLICY_MEDIA_WRITE_FOLDERS]);
    expect(folderPath.enumValues).toContain(MEDIA_FOLDER.BRAND_BANNERS);
  });

  it('accepts a durable write plan targeting the brand-banners folder', async () => {
    expect(await folderError(MEDIA_FOLDER.BRAND_BANNERS)).toBeUndefined();
  });

  it('still accepts the pre-#493 folders (brands, categories)', async () => {
    expect(await folderError(MEDIA_FOLDER.BRANDS)).toBeUndefined();
    expect(await folderError(MEDIA_FOLDER.CATEGORIES)).toBeUndefined();
  });

  it('rejects a folder the durable writer never emits', async () => {
    expect(await folderError('not-a-real-folder')).toBeDefined();
  });

  // Drift guard: every folder admin.service passes to policyMediaWrite.execute
  // (logo -> BRANDS, banner -> BRAND_BANNERS, category media -> CATEGORIES) must
  // be in the enum source, or that save fails Mongoose validation — the #706 bug.
  it('covers every folder the durable media writer emits', async () => {
    for (const folder of [
      MEDIA_FOLDER.BRANDS,
      MEDIA_FOLDER.BRAND_BANNERS,
      MEDIA_FOLDER.CATEGORIES,
    ]) {
      expect(await folderError(folder)).toBeUndefined();
    }
  });
});
