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
// `heightFlexible` marks the CARDS, which size to their own artwork. The
// hero is a fixed 16:9 frame and holds its shape.
export const QUEST_BANNER_FIELDS = [
  {
    key: 'banner_en',
    label: 'Banner EN',
    required: true,
    width: 1920,
    height: 1080,
    heightFlexible: false,
  },
  {
    key: 'banner_th',
    label: 'Banner TH',
    required: true,
    width: 1920,
    height: 1080,
    heightFlexible: false,
  },
  {
    key: 'sub_banner_en',
    label: 'Sub banner EN',
    required: true,
    width: 1216,
    height: 930,
    heightFlexible: true,
  },
  {
    key: 'sub_banner_th',
    label: 'Sub banner TH',
    required: true,
    width: 1216,
    height: 930,
    heightFlexible: true,
  },
  {
    key: 'sub_banner_right_en',
    label: 'Sub banner right EN',
    required: false,
    width: 484,
    height: 320,
    heightFlexible: true,
  },
  {
    key: 'sub_banner_right_th',
    label: 'Sub banner right TH',
    required: false,
    width: 484,
    height: 320,
    heightFlexible: true,
  },
  {
    // The quest card, on the list screen. Facebook cover ratio. NOT flexible:
    // a card in a grid holds its frame, so bigger is fine only at the same
    // shape. Optional because every quest that exists predates it.
    key: 'card_banner_en',
    label: 'Card banner EN',
    required: false,
    width: 851,
    height: 315,
    heightFlexible: false,
  },
  {
    key: 'card_banner_th',
    label: 'Card banner TH',
    required: false,
    width: 851,
    height: 315,
    heightFlexible: false,
  },
] as const;

/**
 * How many times its own width a flexible-height banner may be. Runtime copy
 * of `QUEST_MEDIA_MAX_HEIGHT_MULTIPLE`; parity is asserted by the contract spec.
 */
export const QUEST_BANNER_MAX_HEIGHT_MULTIPLE = 3;

/**
 * Quest banners cap at 8 MB, tighter than the 10 MB the media pipeline allows
 * everywhere else. A quest save carries up to six images in ONE multipart
 * request, so the global per-file limit is the wrong ceiling here.
 */
export const QUEST_BANNER_MAX_BYTES = 8 * 1024 * 1024;

/**
 * How far an upload's aspect ratio may drift from its slot's.
 *
 * Export tools round: 1921x1080 is the same picture as 1920x1080 to anyone
 * looking at it. Refusing that would teach operators to fight the form. 2% is
 * wide enough for rounding and narrow enough to still reject 4:3 or square
 * art, which is what actually breaks the customer screen.
 */
const QUEST_BANNER_RATIO_TOLERANCE = 0.02;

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
      `${label} isn't a picture we can use. Save it as PNG, JPG or WebP.`,
    );
  }

  let buffer: Buffer;
  try {
    buffer = await readMulterUploadBuffer(file);
  } catch {
    throw new BadRequestException(
      `${label} couldn't be opened. Choose another picture.`,
    );
  }
  if (!buffer.length) {
    throw new BadRequestException(`${label} is empty. Choose another picture.`);
  }
  // The tighter of the two: the pipeline's global per-file ceiling, and the
  // quest-specific cap. A quest save carries up to six images in one request.
  const maxBytes = Math.min(resolveMaxUploadBytes(), QUEST_BANNER_MAX_BYTES);
  if (buffer.length > maxBytes) {
    throw new BadRequestException(
      `${label} is too large. Use a picture under ${Math.floor(maxBytes / (1024 * 1024))} MB.`,
    );
  }

  let width: number;
  let height: number;
  try {
    const metadata = await sharp(buffer, { failOn: 'error' }).metadata();
    if (
      !metadata.width ||
      !metadata.height ||
      !['png', 'jpeg', 'webp'].includes(metadata.format ?? '')
    ) {
      throw new Error('unsupported image');
    }
    width = metadata.width;
    height = metadata.height;
  } catch {
    throw new BadRequestException(
      `${label} isn't a picture we can use. Save it as PNG, JPG or WebP.`,
    );
  }

  assertQuestBannerShape(key, width, height);
}

/**
 * The shape rules, decided 1 Sep 2026: an upload may be BIGGER than the slot's
 * target, but must hold the slot's shape and must not be smaller.
 *
 * Shape is checked before size on purpose. A picture that is both the wrong
 * shape and too small has one real problem — it is the wrong picture — and
 * naming the size first sends the operator to re-export at a bigger version of
 * the same mistake.
 */
function assertQuestBannerShape(
  key: QuestBannerKey,
  width: number,
  height: number,
): void {
  const slot = QUEST_BANNER_FIELDS.find((field) => field.key === key)!;
  const size = `${width} × ${height}`;

  // Width is a floor on EVERY slot: a narrow upload is upscaled by the layout
  // and looks soft on every phone, whatever the slot's height rule is.
  if (width < slot.width) {
    throw new BadRequestException(
      `${slot.label} is too narrow. It needs to be at least ${slot.width} pixels wide. Yours is ${size}.`,
    );
  }

  if (slot.heightFlexible) {
    // A card sizes to its artwork, so there is no shape to hold — only a
    // ceiling, or one wrong export renders as a screen-height ribbon.
    const maxHeight = width * QUEST_BANNER_MAX_HEIGHT_MULTIPLE;
    if (height > maxHeight) {
      throw new BadRequestException(
        `${slot.label} is too tall. It can be any height up to ${maxHeight} pixels for a picture this wide. Yours is ${size}.`,
      );
    }
    return;
  }

  const target = `${slot.width} × ${slot.height}`;

  const ratioDelta =
    Math.abs(width / height - slot.width / slot.height) /
    (slot.width / slot.height);
  if (ratioDelta > QUEST_BANNER_RATIO_TOLERANCE) {
    throw new BadRequestException(
      `${slot.label} is the wrong shape. It needs to be ${target} — or any bigger picture with the same shape. Yours is ${size}.`,
    );
  }

  if (height < slot.height) {
    throw new BadRequestException(
      `${slot.label} is too small. It needs to be at least ${target}. Yours is ${size}.`,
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
      throw new BadRequestException(`${label} accepts one picture only.`);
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
