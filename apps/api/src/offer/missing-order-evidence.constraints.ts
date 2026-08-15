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
 * SCOPE (#1861, founder call 2026-08-15): the fence originally stood "pending
 * malware scanning". That plan was replaced — evidence is made safe by DECODE +
 * RE-ENCODE (`neutralizeEvidenceImage` in media/image-optimizer.service.ts),
 * not by an AV verdict: the reviewing admin never receives a byte the member
 * sent, only a freshly encoded WebP our own sharp pipeline produced. A declared
 * mime type is still a client-supplied label, never proof of content — the
 * proof is the magic-byte check plus the decode itself, and a file that fails
 * either is rejected, never stored. What remains fenced is rollout, not
 * safety: the surface ships dark behind `MISSING_ORDER_EVIDENCE_ENABLED`
 * (see `isMissingOrderEvidenceEnabled`) until the client work lands.
 */

/** Maximum evidence images per claim. Matches the customer app's picker cap. */
export const MISSING_ORDER_EVIDENCE_MAX_FILES = 5;

/** Maximum bytes per evidence image. Matches the customer app's stated limit. */
export const MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Accepted evidence content types.
 *
 * A short allowlist, not an `image/` prefix test like the avatar route uses.
 * This comment used to justify the allowlist by the fact that evidence bytes
 * were "never decoded or re-encoded" (the optimizer skips private folders and
 * the admin streamed the member's bytes back verbatim). #1861 inverted that:
 * every accepted file is now decoded and re-encoded as WebP by
 * `neutralizeEvidenceImage` before storage, so the admin only ever streams
 * bytes our own encoder produced. The allowlist still matters, for a different
 * reason — it names the formats our sharp pipeline is expected to decode, and
 * `image/svg+xml` stays out: an SVG is markup with script in it, not a photo
 * of a receipt, and rasterizing member-supplied SVG would drag a whole new
 * parser class (librsvg) into the member-facing path for no legitimate use.
 *
 * `image/jpg` is a non-standard label some device pickers still emit for an
 * ordinary JPEG; it carries nothing `image/jpeg` does not, and refusing it would
 * bounce a genuine receipt over a client bug the member cannot fix.
 *
 * HEIC/HEIF (founder-accepted recommendation 2026-08-15, #1861 slice 3):
 * DROPPED, reversibly. The deployed prebuilt sharp/libvips cannot decode
 * HEVC-compressed HEIC (the codec is patent-encumbered and not bundled), so an
 * accepted `image/heic` iPhone receipt would 400 at `neutralizeEvidenceImage`
 * and — this path being all-or-nothing per claim — bounce the WHOLE claim.
 * Refusing the label up front yields a per-file `mime_mismatch` the client can
 * explain instead of a dead claim. TO RESTORE: re-add 'image/heic' and
 * 'image/heif' here, in the contracts copy
 * (`packages/contracts/src/missing-order-evidence.ts` — the parity spec fails
 * until both agree), and restore the HEIF `ftyp`-brand branch in
 * `src/media/image-optimizer.service.ts` — when the native picker (which
 * converts HEIC→JPEG on pick) ships.
 */
export const MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
] as const;

export type MissingOrderEvidenceMimeType =
  (typeof MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES)[number];

/**
 * Machine-parseable marker on every per-file evidence rejection (#1861
 * slice 3). Runtime copy of the contracts value — parity-fenced like the
 * allowlist above.
 */
export const MISSING_ORDER_EVIDENCE_REJECTED_CODE = 'EVIDENCE_FILE_REJECTED';

/**
 * Stable per-file rejection kinds (runtime copy; see the contracts module for
 * the meaning of each kind). The client maps these to copy — the human
 * `message` string is never the contract.
 */
export const MISSING_ORDER_EVIDENCE_REJECTION_REASONS = [
  'mime_mismatch',
  'unreadable',
  'too_large',
  'too_many',
] as const;

export type MissingOrderEvidenceRejectionReason =
  (typeof MISSING_ORDER_EVIDENCE_REJECTION_REASONS)[number];

export function isMissingOrderEvidenceRejectionReason(
  value: unknown,
): value is MissingOrderEvidenceRejectionReason {
  return (
    typeof value === 'string' &&
    (MISSING_ORDER_EVIDENCE_REJECTION_REASONS as readonly string[]).includes(
      value,
    )
  );
}

/** Body shape every per-file rejection carries beside its HTTP status. */
export type MissingOrderEvidenceRejectionPayload = {
  message: string;
  code: typeof MISSING_ORDER_EVIDENCE_REJECTED_CODE;
  file: string;
  reason: MissingOrderEvidenceRejectionReason;
};

/**
 * Build the structured body for a per-file rejection. `message` is the exact
 * human string older clients already display verbatim (HttpException lifts a
 * body's `message` into the exception's own message, so `error.message` and
 * response envelopes are unchanged); `code`/`file`/`reason` ride beside it for
 * clients that parse structure. Same `{ code, message }` convention as
 * `AGE_ATTESTATION_REQUIRED` in auth.service.ts.
 */
export function buildMissingOrderEvidenceRejection(
  message: string,
  file: string,
  reason: MissingOrderEvidenceRejectionReason,
): MissingOrderEvidenceRejectionPayload {
  return {
    message,
    code: MISSING_ORDER_EVIDENCE_REJECTED_CODE,
    file,
    reason,
  };
}

/** Env var that arms the missing-order evidence upload path (#1861 slice 1). */
export const MISSING_ORDER_EVIDENCE_ENABLED_ENV =
  'MISSING_ORDER_EVIDENCE_ENABLED';

/**
 * #1861 slice 1 — evidence uploads ship DARK.
 *
 * Enabled ONLY when the variable is the literal string '1'. Anything else —
 * unset, '0', 'true', whitespace, garbage — keeps today's fence byte-for-byte:
 * a 503 carrying `MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE` before any DB or
 * storage I/O. '1' is deliberately the only truthy spelling so a copy-pasted
 * "true" or a half-configured variable can never open a member-facing upload
 * surface by accident.
 *
 * Default-off because the surface must not appear before the client work
 * lands: the customer app has no upload UI yet (slice 2), so an early-open
 * server would only ever serve hand-rolled requests. Read at REQUEST time,
 * never at module load — flipping the variable takes effect without a deploy,
 * and tests can flip it per case.
 */
export function isMissingOrderEvidenceEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[MISSING_ORDER_EVIDENCE_ENABLED_ENV] === '1';
}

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
    // A count overflow has no single culprit; name the first file PAST the
    // ceiling so the client can point at something concrete to remove.
    const overflowName =
      files[MISSING_ORDER_EVIDENCE_MAX_FILES]?.originalname?.trim() ||
      'attachment';
    throw new BadRequestException(
      buildMissingOrderEvidenceRejection(
        `Attach at most ${MISSING_ORDER_EVIDENCE_MAX_FILES} images.`,
        overflowName,
        'too_many',
      ),
    );
  }

  const maxBytes = resolveMissingOrderEvidenceMaxBytes(env);
  const maxMegabytes = Math.floor(maxBytes / (1024 * 1024));

  for (const file of files) {
    const name = file?.originalname?.trim() || 'attachment';
    if (!isMissingOrderEvidenceMimeType(file?.mimetype)) {
      throw new BadRequestException(
        buildMissingOrderEvidenceRejection(
          `${name} is not an accepted image. Attach a JPEG, PNG, or WebP image.`,
          name,
          'mime_mismatch',
        ),
      );
    }
    if (Number(file?.size) > maxBytes) {
      // Pinned 413, as shipped — only the payload gained structure.
      throw new PayloadTooLargeException(
        buildMissingOrderEvidenceRejection(
          `${name} is larger than ${maxMegabytes} MB.`,
          name,
          'too_large',
        ),
      );
    }
  }
}
