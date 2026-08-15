import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';

import { resolveMaxUploadBytes } from 'src/media/media-folders.config';

/**
 * Runtime copy of the missing-order evidence constraints from
 * `@gogocash/contracts` (`missing-order-evidence.ts`). Duplicated on purpose:
 * the API's SWC build cannot load that source-consumed package, so it consumes
 * it for TYPES only — same reason `GUEST_AFF_SUB` and the admin notification
 * key regex live twice. `missing-order-evidence.contract-parity.spec.ts` turns
 * drift between the two into a red build.
 *
 * Why these numbers exist at all (#1861): the customer app promised "up to 5
 * images, 5 MB each" while this API accepted 10 files at the 10 MB platform
 * budget. The stricter pair is canonical — a server that silently accepts more
 * than its own client offers hands the larger budget to exactly one kind of
 * caller: a hand-rolled request.
 *
 * SCOPE: evidence upload is fenced off end to end pending malware scanning
 * (see `MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE`). A declared mime type is a
 * client-supplied label, never proof of content — nothing here is a substitute
 * for the scan that must land before that fence is lifted.
 */

/** Maximum evidence images per claim. Matches the customer app's picker cap. */
export const MISSING_ORDER_EVIDENCE_MAX_FILES = 5;

/** Maximum bytes per evidence image. Matches the customer app's stated limit. */
export const MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Accepted evidence content types.
 *
 * A short allowlist, not an `image/` prefix test like the avatar route uses.
 * Evidence lands in a private folder that `image-optimizer.service` explicitly
 * skips (media/image-optimizer.service.ts:19-24), so these bytes are never
 * decoded or re-encoded — the only consumer is an admin streaming the object
 * back to review a claim. Under those conditions `image/svg+xml` is not a
 * picture, it is markup with script in it, and a prefix test waves it through.
 *
 * `image/jpg` is a non-standard label some device pickers still emit for an
 * ordinary JPEG; it carries nothing `image/jpeg` does not, and refusing it would
 * bounce a genuine receipt over a client bug the member cannot fix.
 */
export const MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
] as const;

export type MissingOrderEvidenceMimeType =
  (typeof MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES)[number];

/**
 * Reduce a raw multipart content type to its bare, comparable form. A part
 * header may arrive cased differently or carrying parameters
 * (`image/jpeg; charset=binary`); both describe an accepted type.
 */
function normalizeMimeType(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.split(';')[0].trim().toLowerCase();
}

export function isMissingOrderEvidenceMimeType(
  value: unknown,
): value is MissingOrderEvidenceMimeType {
  const normalized = normalizeMimeType(value);
  return (
    normalized !== '' &&
    (MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES as readonly string[]).includes(
      normalized,
    )
  );
}

/**
 * Per-file byte cap for the multer interceptor and the post-upload check.
 *
 * The evidence budget, floored by the platform budget so that lowering
 * `MEDIA_MAX_UPLOAD_BYTES` globally still binds here. Taking the minimum rather
 * than the evidence constant alone means an operator tightening the platform cap
 * is never silently overridden by this route.
 */
export function resolveMissingOrderEvidenceMaxBytes(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return Math.min(
    resolveMaxUploadBytes(env),
    MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES,
  );
}

/**
 * Refuse an evidence set that breaks the shared constraints.
 *
 * Multer's own `limits` already reject an oversized or over-count upload before
 * the bytes are buffered — this is the second, in-handler pass that also covers
 * the content type, which multer has no opinion about. Both exist because the
 * multer layer is configuration (easy to drop in a refactor) and this one is
 * covered by tests.
 */
export function assertMissingOrderEvidenceAcceptable(
  files: Express.Multer.File[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (files === undefined || files === null) return;
  if (!Array.isArray(files)) {
    throw new BadRequestException(
      'Evidence files must be provided as an array.',
    );
  }
  if (files.length === 0) return;

  if (files.length > MISSING_ORDER_EVIDENCE_MAX_FILES) {
    throw new BadRequestException(
      `Attach at most ${MISSING_ORDER_EVIDENCE_MAX_FILES} images.`,
    );
  }

  const maxBytes = resolveMissingOrderEvidenceMaxBytes(env);
  const maxMegabytes = Math.floor(maxBytes / (1024 * 1024));

  for (const file of files) {
    const name = file?.originalname?.trim() || 'attachment';
    if (!isMissingOrderEvidenceMimeType(file?.mimetype)) {
      throw new BadRequestException(
        `${name} is not an accepted image. Attach a JPEG, PNG, WebP, or HEIC image.`,
      );
    }
    if (Number(file?.size) > maxBytes) {
      throw new PayloadTooLargeException(
        `${name} is larger than ${maxMegabytes} MB.`,
      );
    }
  }
}
