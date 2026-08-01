import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

import { readMulterUploadBuffer } from 'src/common/multer-upload-buffer';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';

/**
 * Runtime copy of the canonical registry in
 * `packages/contracts/src/quest-media.ts`. The API's SWC runtime cannot load
 * that source package, so the list lives twice — drift is caught by
 * `quest-media-slots.contract-parity.spec.ts`.
 *
 * `required` is per-slot, not global: the right-hand sub banner is optional, so
 * quests created before it (and quests that simply do not want that card) stay
 * valid. Do not collapse this back into "every field is required".
 */
export const QUEST_BANNER_FIELDS = [
  { key: 'banner_en', label: 'Banner EN', required: true },
  { key: 'banner_th', label: 'Banner TH', required: true },
  { key: 'sub_banner_en', label: 'Sub banner EN', required: true },
  { key: 'sub_banner_th', label: 'Sub banner TH', required: true },
  { key: 'sub_banner_right_en', label: 'Sub banner right EN', required: false },
  { key: 'sub_banner_right_th', label: 'Sub banner right TH', required: false },
] as const;

export type QuestBannerKey = (typeof QUEST_BANNER_FIELDS)[number]['key'];
export type QuestBannerFiles = Partial<
  Record<QuestBannerKey, Express.Multer.File[]>
>;

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

const REQUIRED_COUNT_WORDS: Record<number, string> = {
  2: 'two',
  4: 'four',
  6: 'six',
};

function missingBannerMessage(keys: QuestBannerKey[]): string {
  const required = QUEST_BANNER_FIELDS.filter(({ required }) => required);
  // Derived, not literal: the count must track the required set, or operators
  // are told to upload "four" banners while the form asks for a different number.
  const count =
    REQUIRED_COUNT_WORDS[required.length] ?? String(required.length);
  const labels = required
    .filter(({ key }) => keys.includes(key))
    .map(({ label }) => label);
  return `All ${count} quest banners are required when creating a quest: ${labels.join(', ')}.`;
}

async function assertGenuineImage(
  key: QuestBannerKey,
  file: Express.Multer.File,
): Promise<void> {
  const label = QUEST_BANNER_FIELDS.find((field) => field.key === key)!.label;
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype)) {
    throw new BadRequestException(
      `${label} must be a genuine PNG, JPEG, or WebP image. Please choose the image again.`,
    );
  }

  let buffer: Buffer;
  try {
    buffer = await readMulterUploadBuffer(file);
  } catch {
    throw new BadRequestException(
      `${label} could not be read. Please choose the image again.`,
    );
  }
  if (!buffer.length) {
    throw new BadRequestException(
      `${label} is empty. Please choose the image again.`,
    );
  }
  const maxBytes = resolveMaxUploadBytes();
  if (buffer.length > maxBytes) {
    throw new BadRequestException(
      `${label} is too large. Please upload an image under ${Math.floor(maxBytes / (1024 * 1024))} MB.`,
    );
  }

  try {
    const metadata = await sharp(buffer, { failOn: 'error' }).metadata();
    if (
      !metadata.width ||
      !metadata.height ||
      !['png', 'jpeg', 'webp'].includes(metadata.format ?? '')
    ) {
      throw new Error('unsupported image');
    }
  } catch {
    throw new BadRequestException(
      `${label} must be a genuine PNG, JPEG, or WebP image. Please choose the image again.`,
    );
  }
}

/**
 * Validate the entire selected set before callers prepare media, journal an
 * intent, write an object, or mutate a quest. Body strings are intentionally
 * absent from this contract and can never prove a new upload.
 */
export async function validateQuestBannerFiles(
  files: QuestBannerFiles = {},
  requireCompleteSet: boolean,
): Promise<Map<QuestBannerKey, Express.Multer.File>> {
  const selected = new Map<QuestBannerKey, Express.Multer.File>();
  const missing: QuestBannerKey[] = [];

  for (const { key, label, required } of QUEST_BANNER_FIELDS) {
    const candidates = files[key] ?? [];
    if (candidates.length > 1) {
      throw new BadRequestException(
        `${label} accepts one image only. Please choose a single image.`,
      );
    }
    const file = candidates[0];
    if (!file) {
      if (requireCompleteSet && required) missing.push(key);
      continue;
    }
    selected.set(key, file);
  }

  if (missing.length > 0) {
    throw new BadRequestException(missingBannerMessage(missing));
  }

  // Decode the complete set before returning any file to a media preparer.
  for (const [key, file] of selected) {
    await assertGenuineImage(key, file);
  }
  return selected;
}

/**
 * Multer field registration, derived from the slot registry. A slot missing
 * here makes multer throw `Unexpected field` and 500 the request before
 * validation can produce a useful message.
 */
export const QUEST_BANNER_UPLOAD_FIELDS = QUEST_BANNER_FIELDS.map(
  ({ key }) => ({
    name: key as string,
    maxCount: 1,
  }),
);

/**
 * Every place a live quest can reference a stored media URL: the flat public
 * URL and the `banner_assets` provenance record, for each slot.
 *
 * The media-cleanup worker uses this as its live-reference guard before
 * deleting an R2 object. A slot missing here is silent data loss, which is why
 * it is derived rather than hand-written.
 */
export function questMediaLiveReferenceClauses(
  url: string,
): Record<string, string>[] {
  return QUEST_BANNER_FIELDS.flatMap(({ key }) => [
    { [key]: url },
    { [`banner_assets.${key}.url`]: url },
  ]);
}
