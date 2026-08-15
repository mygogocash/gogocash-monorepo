import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';

import {
  isPrivateMediaFolder,
  MEDIA_FOLDER,
  MediaFolder,
} from './media-folders.config';
import { assertBrandMediaShape } from './brand-media-shape';

/**
 * Automatic upload-time image optimization.
 *
 * Admin uploads used to land in R2 verbatim — 9 MB banner PNGs shipped
 * straight to customers. Every public display upload is now resized to a
 * per-folder max width and re-encoded as WebP (keeps alpha, universally
 * decodable by browsers and expo-image) before storage.
 *
 * Deliberately skipped by `optimizeUpload`:
 * - private evidence folders — withdraw slips are ADMIN-uploaded proof of our
 *   own payouts and stay byte-identical; missing-order evidence is skipped
 *   here because it has ALREADY been re-encoded by `neutralizeEvidenceImage`
 *   before `StoredMediaService.upload` runs, and a second lossy pass would
 *   only cost receipt readability;
 * - SVG/GIF/unknown types — pass through untouched;
 * - anything that fails to decode — the ORIGINAL is stored instead; an
 *   optimizer bug must never block an ADMIN upload.
 *
 * #1861 (founder call 2026-08-15) — member evidence inverts two of the rules
 * above, on purpose. The old policy read "proof documents must stay
 * byte-identical to what the user sent"; it was written when the plan of
 * record was AV scanning before storage. The founder replaced that plan with
 * DECODE + RE-ENCODE: the reviewing admin must never receive a byte the
 * member sent, only a freshly encoded image this pipeline produced. So for
 * MEMBER-uploaded missing-order evidence:
 * (1) NOT byte-identical — re-encoded WebP q100 (readability is the
 *     requirement, not bytes);
 * (2) a decode failure REJECTS the file (typed error → 400 upstream) instead
 *     of falling back to the original — storing a member file no decoder can
 *     read, on the strength of its label, is exactly the payload channel this
 *     exists to close.
 * Withdraw slips keep the old byte-identical rule: their uploader is an admin.
 */

const WEBP_QUALITY = 82;

// Brand artwork contains sharp typography, hard color boundaries, and transparency that
// visibly soften at the generic q82 upload tier. Keep other folders on the lean default,
// while square logos and wide shop heroes use the high-fidelity tier. The size guard in
// optimizeUpload still stores the ORIGINAL when the richer encode is not smaller.
const WEBP_QUALITY_BY_FOLDER: Partial<Record<MediaFolder, number>> = {
  [MEDIA_FOLDER.BRAND_BANNERS]: 100,
  [MEDIA_FOLDER.BRANDS]: 100,
};

const OPTIMIZABLE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

const DEFAULT_MAX_IMAGE_WIDTH = 1920;

const MAX_IMAGE_WIDTH_BY_FOLDER: Partial<Record<MediaFolder, number>> = {
  [MEDIA_FOLDER.BANNER_HOME]: 1920,
  [MEDIA_FOLDER.BANNER_SPECIFIC_PAGE]: 1920,
  // Full-bleed modal artwork; same cap as the other banner folders.
  [MEDIA_FOLDER.APP_OPEN_POPUPS]: 1920,
  // Shop heroes can span a retina desktop viewport; 2560 prevents browser upscaling
  // without retaining the full 3840px source. BRANDS stays 1024 because logos render
  // at <=320px and raising it would inflate every card image.
  [MEDIA_FOLDER.BRAND_BANNERS]: 2560,
  [MEDIA_FOLDER.BRANDS]: 1024,
  [MEDIA_FOLDER.CATEGORIES]: 512,
  [MEDIA_FOLDER.QUESTS]: 1920,
  [MEDIA_FOLDER.PROFILE_AVATARS]: 512,
};

export function resolveMaxImageWidth(folder: MediaFolder): number {
  return MAX_IMAGE_WIDTH_BY_FOLDER[folder] ?? DEFAULT_MAX_IMAGE_WIDTH;
}

export function resolveWebpQuality(folder: MediaFolder): number {
  return WEBP_QUALITY_BY_FOLDER[folder] ?? WEBP_QUALITY;
}

export function resolveWebpOptions(folder: MediaFolder) {
  const highFidelityBrandMedia =
    folder === MEDIA_FOLDER.BRANDS || folder === MEDIA_FOLDER.BRAND_BANNERS;
  return {
    quality: resolveWebpQuality(folder),
    ...(highFidelityBrandMedia
      ? {
          alphaQuality: 100,
          effort: 5,
          smartSubsample: true,
        }
      : {}),
  };
}

function webpFilename(originalname: string): string {
  const trimmed = originalname?.trim() || 'upload';
  const dotIndex = trimmed.lastIndexOf('.');
  const base = dotIndex > 0 ? trimmed.slice(0, dotIndex) : trimmed;
  return `${base}.webp`;
}

/**
 * Stable kinds a neutralization failure can carry (#1861 slice 3). A strict
 * subset of the contract's `MISSING_ORDER_EVIDENCE_REJECTION_REASONS` —
 * asserted by `missing-order-evidence.contract-parity.spec.ts` — declared
 * locally because media must not import from offer (offer already imports
 * from media).
 */
export const EVIDENCE_IMAGE_REJECTION_KINDS = [
  'mime_mismatch',
  'unreadable',
] as const;

export type EvidenceImageRejectionKind =
  (typeof EVIDENCE_IMAGE_REJECTION_KINDS)[number];

/**
 * Typed rejection for a member evidence file that failed neutralization
 * (#1861). Carries the file name, a stable machine-parseable kind, and a
 * member-safe human reason; the service layer maps it to a 400 whose payload
 * carries all three. Deliberately NOT a Nest exception: this module decides
 * whether bytes are acceptable, the caller decides what that means over HTTP.
 */
export class EvidenceImageRejectionError extends Error {
  constructor(
    readonly fileName: string,
    readonly kind: EvidenceImageRejectionKind,
    readonly reason: string,
  ) {
    super(`${fileName}: ${reason}`);
    this.name = 'EvidenceImageRejectionError';
  }
}

/** Evidence re-encode quality: readability is the requirement, not bytes. */
const EVIDENCE_WEBP_QUALITY = 100;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Same normalization the evidence mime allowlist applies: bare, comparable. */
function normalizeDeclaredMime(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.split(';')[0].trim().toLowerCase();
}

/**
 * Does the buffer's magic number agree with the mime type the client DECLARED?
 * A declared mime type is a label, never proof — this reads the bytes, the way
 * the repo's asset-side control does. An unknown declared type is a mismatch
 * by definition: the evidence allowlist upstream names every type this
 * function must understand.
 */
function magicBytesMatchDeclaredMime(
  buffer: Buffer,
  declaredMime: string,
): boolean {
  switch (declaredMime) {
    case 'image/jpeg':
    case 'image/jpg':
      return (
        buffer.length >= 3 &&
        buffer[0] === 0xff &&
        buffer[1] === 0xd8 &&
        buffer[2] === 0xff
      );
    case 'image/png':
      return buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_MAGIC);
    case 'image/webp':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    /*
     * image/heic + image/heif deliberately have NO branch (#1861 slice 3,
     * founder-accepted 2026-08-15): they were dropped from the evidence
     * allowlist because the deployed prebuilt sharp/libvips cannot decode
     * HEVC-compressed HEIC, so they fall to the default mismatch here, keeping
     * this table and the allowlist in agreement. When the native picker
     * (HEIC→JPEG on pick) ships and the allowlist restores the two entries,
     * restore the ISOBMFF `ftyp`-brand check from this file's git history
     * (HEIF_FTYP_BRANDS, mirroring scripts/image-asset-magic-bytes.test.mjs).
     */
    default:
      return false;
  }
}

/**
 * #1861 (founder call 2026-08-15) — neutralize a MEMBER-uploaded evidence
 * image by decoding it and re-encoding it with our own encoder. The admin who
 * reviews the claim must never receive a byte the member sent; polyglot files,
 * steganographic payloads, and decoder exploits hidden behind a plausible
 * label do not survive a decode + re-encode, and nothing here tries to
 * enumerate them.
 *
 * Pipeline, all-or-nothing per file:
 * (a) magic bytes must agree with the DECLARED allowlisted mime — the label
 *     is checked against the bytes, not trusted;
 * (b) sharp must decode it;
 * (c) re-encode as WebP quality 100 — alpha kept, NO resize: receipts need
 *     every pixel readable, so bytes are spent, not saved. `.rotate()` bakes
 *     EXIF orientation in first, and the re-encode then strips all metadata —
 *     including any GPS position the member's camera embedded.
 *
 * ANY failure throws `EvidenceImageRejectionError` (service maps it to a 400
 * naming the file). NEVER falls back to the original bytes — that fallback is
 * `optimizeUpload`'s rule for ADMIN uploads and is exactly wrong here.
 *
 * Decoder exposure: sharp already decodes admin uploads today (optimizeUpload
 * above), so pointing it at member uploads adds no new decoder exposure class
 * — it widens who can reach a parser we already run, while removing the path
 * where unparsed member bytes reach an admin's browser.
 *
 * Returns a NEW file object; the caller's input is never mutated.
 */
export async function neutralizeEvidenceImage(
  file: Express.Multer.File,
): Promise<Express.Multer.File> {
  const fileName = file?.originalname?.trim() || 'attachment';
  const buffer = file?.buffer;
  if (!buffer || buffer.length === 0) {
    throw new EvidenceImageRejectionError(
      fileName,
      'unreadable',
      'the file arrived without readable content. Attach the image again.',
    );
  }
  const declaredMime = normalizeDeclaredMime(file.mimetype);
  if (!magicBytesMatchDeclaredMime(buffer, declaredMime)) {
    throw new EvidenceImageRejectionError(
      fileName,
      'mime_mismatch',
      'the file content does not match its declared image type. Attach the original photo or screenshot.',
    );
  }
  let neutralizedBuffer: Buffer;
  try {
    neutralizedBuffer = await sharp(buffer)
      .rotate() // bake EXIF orientation in before the re-encode strips it
      .webp({ quality: EVIDENCE_WEBP_QUALITY, alphaQuality: 100 })
      .toBuffer();
  } catch {
    throw new EvidenceImageRejectionError(
      fileName,
      'unreadable',
      'the image could not be read. Attach the original photo or screenshot.',
    );
  }
  return {
    ...file,
    buffer: neutralizedBuffer,
    mimetype: 'image/webp',
    originalname: webpFilename(fileName),
    size: neutralizedBuffer.length,
  };
}

@Injectable()
export class ImageOptimizerService {
  private readonly logger = new Logger(ImageOptimizerService.name);

  async optimizeUpload(
    file: Express.Multer.File,
    folder: MediaFolder,
  ): Promise<Express.Multer.File> {
    if (isPrivateMediaFolder(folder)) {
      return file;
    }

    await assertBrandMediaShape(file, folder);

    if (!file?.buffer || !OPTIMIZABLE_MIME_TYPES.has(file.mimetype)) {
      return file;
    }

    try {
      const optimizedBuffer = await sharp(file.buffer)
        .rotate() // bake EXIF orientation in before it is stripped by re-encode
        .resize({
          width: resolveMaxImageWidth(folder),
          withoutEnlargement: true,
        })
        .webp(resolveWebpOptions(folder))
        .toBuffer();

      if (optimizedBuffer.length >= file.buffer.length) {
        return file;
      }

      this.logger.log(
        `Optimized upload folder=${folder} ${file.buffer.length} -> ${optimizedBuffer.length} bytes (${file.originalname})`,
      );

      return {
        ...file,
        buffer: optimizedBuffer,
        mimetype: 'image/webp',
        originalname: webpFilename(file.originalname),
        size: optimizedBuffer.length,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(
        `Image optimization failed folder=${folder} name=${file.originalname}: ${message} — storing original`,
      );
      return file;
    }
  }
}
