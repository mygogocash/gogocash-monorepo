import { createHash } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';

import { normalizeSlugSegment } from 'src/common/mongo-query';

const GCS_PUBLIC_HOST = 'storage.googleapis.com';
const LOCAL_MEDIA_PREFIX = 'local-media:';
const READABLE_MEDIA_ORIGINAL_PREFIX = 'readable-media-v1--';

export type GcsObjectLocation = {
  bucket: string;
  objectKey: string;
};

/**
 * Build a stable, slugified object key `<folder>/<timestamp>-<name>.<ext>`.
 * Shared by every object-storage backend (GCS, R2) so key shape is identical
 * regardless of where the bytes land.
 */
export function buildMediaObjectKey(
  folder: string,
  originalName: string,
): string {
  const trimmed = (originalName || 'upload.bin').trim();
  const dotIndex = trimmed.lastIndexOf('.');
  const baseName = dotIndex > 0 ? trimmed.slice(0, dotIndex) : trimmed;
  const extension =
    dotIndex > 0 ? trimmed.slice(dotIndex + 1).toLowerCase() : '';
  const safeBase = normalizeSlugSegment(baseName, 120) || 'upload';
  const safeExtension = extension.replace(/[^a-z0-9]+/gi, '').slice(0, 10);
  const safeName = safeExtension ? `${safeBase}.${safeExtension}` : safeBase;
  const safeFolder = normalizeSlugSegment(folder, 80) || 'uploads';
  return `${safeFolder}/${Date.now()}-${safeName}`;
}

/**
 * Stable key for bytes owned by one immutable command attempt. Recovery within
 * that attempt resolves to the same object, while a clean retry's new attempt
 * token resolves to a distinct key. The full digest prevents different bytes
 * from sharing a key.
 */
export function buildCommandOwnedMediaObjectKey(
  folder: string,
  ownerKey: string,
  ownerAttemptToken: string,
  sha256: string,
  originalName: string,
): string {
  const safeFolder = normalizeSlugSegment(folder, 80);
  const safeOwner = normalizeSlugSegment(ownerKey, 120);
  const ownerDigest = createHash('sha256')
    .update(ownerKey.normalize('NFKC'))
    .digest('hex')
    .slice(0, 16);
  const safeAttempt = normalizeSlugSegment(ownerAttemptToken, 120);
  const attemptDigest = createHash('sha256')
    .update(ownerAttemptToken.normalize('NFKC'))
    .digest('hex')
    .slice(0, 16);
  const digest = sha256.trim().toLowerCase();
  if (
    !safeFolder ||
    !safeOwner ||
    !safeAttempt ||
    !/^[a-f0-9]{64}$/.test(digest)
  ) {
    throw new Error('Invalid command-owned media identity');
  }
  const trimmed = (originalName || '').trim();
  const dotIndex = trimmed.lastIndexOf('.');
  const extension =
    dotIndex > 0
      ? trimmed
          .slice(dotIndex + 1)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '')
          .slice(0, 10)
      : '';
  const readablePath = parseReadableMediaOriginalName(trimmed);
  if (readablePath) {
    return `${safeFolder}/${readablePath}/${ownerDigest}-${attemptDigest}-${digest}${extension ? `.${extension}` : ''}`;
  }
  return `${safeFolder}/${safeOwner}-${ownerDigest}/${safeAttempt}-${attemptDigest}/${digest}${extension ? `.${extension}` : ''}`;
}

/**
 * Readable-path failures are 400s: on the upload path the original file name
 * is client-controlled, so a malformed readable prefix is a bad request, not a
 * server fault. Strict delete/verify catch and rethrow as a plain Error, so
 * cleanup still fails closed.
 */
function normalizeReadableMediaKeyPath(value: string): string {
  const rawSegments = value
    .normalize('NFKC')
    .split('/')
    .map((segment) => segment.trim());
  if (rawSegments.length < 1 || rawSegments.length > 6) {
    throw new BadRequestException('Invalid readable media path');
  }
  const segments = rawSegments.map((segment) =>
    normalizeSlugSegment(segment, 80),
  );
  if (segments.some((segment) => !segment)) {
    throw new BadRequestException('Invalid readable media path');
  }
  return segments.join('/');
}

function parseReadableMediaOriginalName(originalName: string): string | null {
  const dotIndex = originalName.lastIndexOf('.');
  const baseName =
    dotIndex > 0 ? originalName.slice(0, dotIndex) : originalName;
  if (!baseName.startsWith(READABLE_MEDIA_ORIGINAL_PREFIX)) {
    return null;
  }
  const encodedPath = baseName.slice(READABLE_MEDIA_ORIGINAL_PREFIX.length);
  const encodedSegments = encodedPath.split('--');
  const readablePath = normalizeReadableMediaKeyPath(encodedSegments.join('/'));
  if (readablePath.split('/').join('--') !== encodedPath) {
    throw new BadRequestException('Invalid readable media path');
  }
  return readablePath;
}

/**
 * Encode a human-readable path into the persisted original-name proof.
 *
 * The optimizer may change only the extension (for example PNG -> WebP), so
 * strict deletion can later reconstruct the exact readable object key without
 * adding a schema field or weakening legacy key verification.
 */
export function buildReadableMediaOriginalName(
  keyPath: string,
  originalName: string,
): string {
  const readablePath = normalizeReadableMediaKeyPath(keyPath);
  const trimmed = canonicalMediaOriginalName(originalName);
  const dotIndex = trimmed.lastIndexOf('.');
  const extension =
    dotIndex > 0
      ? trimmed
          .slice(dotIndex + 1)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '')
          .slice(0, 10)
      : '';
  const encodedPath = readablePath.split('/').join('--');
  return `${READABLE_MEDIA_ORIGINAL_PREFIX}${encodedPath}${extension ? `.${extension}` : ''}`;
}

/** Canonical upload inputs shared by idempotency hashing and preparation. */
export function canonicalMediaOriginalName(value: unknown): string {
  if (typeof value !== 'string') return 'upload';
  return value.normalize('NFKC').trim() || 'upload';
}

export function canonicalMediaContentType(value: unknown): string {
  if (typeof value !== 'string') return 'application/octet-stream';
  return (
    value.normalize('NFKC').trim().toLowerCase() || 'application/octet-stream'
  );
}

/**
 * Build a public URL for an R2-served object: `<publicBaseUrl>/<objectKey>`.
 * R2 public access is bucket-scoped to a domain (r2.dev or a custom domain),
 * so — unlike GCS — there is no bucket segment in the path.
 */
export function buildR2PublicUrl(
  publicBaseUrl: string,
  objectKey: string,
): string {
  return buildGcsPublicUrl(publicBaseUrl, objectKey);
}

/**
 * Extract the object key from an R2 public URL, given the configured public
 * base. Returns null when the value isn't under this R2 base (so callers can
 * fall through to GCS / legacy handling). Requires a non-empty base.
 */
export function parseR2PublicUrl(
  value: string,
  publicBaseUrl: string,
): { objectKey: string } | null {
  const base = (publicBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith(`${base}/`)) {
    return null;
  }
  const objectKey = trimmed.slice(base.length + 1).replace(/^\/+/, '');
  return objectKey ? { objectKey } : null;
}

/**
 * True when an object key sits inside `folderPrefix` as the uploader writes it
 * (the same slug rule as buildMediaObjectKey), or inside the one
 * `gcs/<bucket>-<hash>/` segment the GCS→R2 migration nests copies under.
 * Dot segments and backslashes never match, so a key cannot name one folder
 * while pointing at another.
 */
export function isObjectKeyInMediaFolder(
  objectKey: string,
  folderPrefix: string,
): boolean {
  const key = objectKey.trim();
  if (!isCanonicalObjectKey(key)) {
    return false;
  }
  const prefix = `${normalizeSlugSegment(folderPrefix, 80) || 'uploads'}/`;
  const unnested = unnestGcsObjectKey(key);
  return unnested.startsWith(prefix) && unnested.length > prefix.length;
}

/** A key with no dot segments or backslashes, so it names exactly one object. */
export function isCanonicalObjectKey(objectKey: string): boolean {
  return (
    objectKey.length > 0 &&
    !objectKey.includes('\\') &&
    !objectKey.split('/').some((segment) => segment === '.' || segment === '..')
  );
}

/** The original key of a GCS→R2 migrated copy (`gcs/<bucket>-<hash>/<key>`). */
export function unnestGcsObjectKey(objectKey: string): string {
  return /^gcs\/[^/]+\/(.+)$/.exec(objectKey)?.[1] ?? objectKey;
}

export function rewriteGcsPublicUrlToR2(
  gcsUrl: string,
  r2PublicBaseUrl: string,
): string | null {
  const location = parseGcsPublicUrl(gcsUrl);
  if (!location) {
    return null;
  }
  return buildR2PublicUrl(r2PublicBaseUrl, location.objectKey);
}

export function parseGcsPublicUrl(value: string): GcsObjectLocation | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith('https://')) {
    return null;
  }

  try {
    const url = new URL(trimmed);
    if (url.hostname !== GCS_PUBLIC_HOST) {
      return null;
    }

    const path = url.pathname.replace(/^\/+/, '');
    const slashIndex = path.indexOf('/');
    if (slashIndex <= 0) {
      return null;
    }

    const bucket = path.slice(0, slashIndex);
    const objectKey = path.slice(slashIndex + 1);
    if (!bucket || !objectKey) {
      return null;
    }

    return { bucket, objectKey };
  } catch {
    return null;
  }
}

export function isLegacyGoogleDriveFileId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('://') || trimmed.includes('/')) {
    return false;
  }
  return /^[A-Za-z0-9_-]{10,}$/.test(trimmed);
}

export function buildGcsPublicUrl(publicBaseUrl: string, objectKey: string) {
  const base = publicBaseUrl.replace(/\/+$/, '');
  const key = objectKey.replace(/^\/+/, '');
  return `${base}/${key}`;
}

export function buildLocalMediaRef(objectKey: string): string {
  const key = objectKey.replace(/^\/+/, '');
  return `${LOCAL_MEDIA_PREFIX}${key}`;
}

export function parseLocalMediaRef(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith(LOCAL_MEDIA_PREFIX)) {
    return null;
  }
  const objectKey = trimmed
    .slice(LOCAL_MEDIA_PREFIX.length)
    .replace(/^\/+/, '');
  return objectKey || null;
}

export function isLocalMediaRef(value: string): boolean {
  return parseLocalMediaRef(value) != null;
}

export type StoredMediaKind = 'empty' | 'gcs' | 'local' | 'drive_id' | 'other';

export function classifyStoredMediaValue(value: unknown): StoredMediaKind {
  if (value == null) {
    return 'empty';
  }
  const trimmed = String(value).trim();
  if (!trimmed) {
    return 'empty';
  }
  if (parseGcsPublicUrl(trimmed)) {
    return 'gcs';
  }
  if (parseLocalMediaRef(trimmed)) {
    return 'local';
  }
  if (isLegacyGoogleDriveFileId(trimmed)) {
    return 'drive_id';
  }
  return 'other';
}
