// The stored-media fields and their classifier for the D3 media report
// (#3022, plan section 6 step 3), mirrored from the api so the loader takes
// no runtime import from apps/api:
//   - STORED_MEDIA_TARGET_SPECS from apps/api/scripts/stored-media-targets.ts,
//     with each MEDIA_FOLDER value written out;
//   - classifyStoredMediaValue and the parsers it calls, from
//     apps/api/src/media/stored-media.util.ts.
// test/verify-media.test.ts reads both api files and fails when either
// drifts from this copy, so a change there needs the same change here.
//
// The api classifier names an R2 URL `other`. The media report splits the
// canonical R2 refs out of `other` as `r2`, because the founder decision on
// #3022 (2026-10-04) counts as dangling any stored-media value that is
// neither empty nor a canonical R2 ref. A canonical R2 ref is a value the
// api's parseR2PublicUrl accepts under the production media origin
// (PRODUCTION_ORIGINS.media in packages/contracts, which the drift test also
// pins), with a key its isCanonicalObjectKey accepts: no backslash and no
// `.` or `..` segment. A media-staging.gogocash.co URL is R2-hosted but not
// on the canonical origin, so it stays `other`.

/** Mongo collections and fields that may hold stored media URLs or legacy Drive ids. */
export interface StoredMediaTargetSpec {
  readonly collection: string;
  readonly folder?: string;
  readonly fields: readonly string[];
  readonly arrayFields?: readonly string[];
}

export const STORED_MEDIA_TARGET_SPECS: readonly StoredMediaTargetSpec[] = [
  { collection: "banners", folder: "banner-home", fields: ["image_1", "image_2", "image_3", "image_4", "image_5"] },
  { collection: "all_brand_banners", folder: "banner-all-brand", fields: ["image_1", "image_2", "image_3"] },
  { collection: "specific_page_banners", folder: "banner-specific-page", fields: ["image_1", "image_2", "image_3"] },
  { collection: "offers", folder: "brands", fields: ["logo", "logo_desktop", "logo_mobile"] },
  { collection: "offers", folder: "brand-banners", fields: ["banner", "banner_mobile", "logo_circle"] },
  { collection: "categories", folder: "categories", fields: ["image", "banner"] },
  { collection: "quests", folder: "quests", fields: ["banner_en", "banner_th", "sub_banner_en", "sub_banner_th"] },
  { collection: "withdraws", folder: "withdraw-slips", fields: ["slip_file", "return_evidence_file"] },
  { collection: "missionorders", folder: "missing-orders", fields: [], arrayFields: ["attachments"] },
  { collection: "users", folder: "profile-avatars", fields: ["avatar_url"] },
];

export const STORED_MEDIA_KINDS = ["empty", "gcs", "local", "drive_id", "other"] as const;
export type StoredMediaKind = (typeof STORED_MEDIA_KINDS)[number];

const GCS_PUBLIC_HOST = "storage.googleapis.com";
const LOCAL_MEDIA_PREFIX = "local-media:";

function parseGcsPublicUrl(value: string): { bucket: string; objectKey: string } | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("https://")) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.hostname !== GCS_PUBLIC_HOST) {
      return null;
    }
    const path = url.pathname.replace(/^\/+/, "");
    const slashIndex = path.indexOf("/");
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

function isLegacyGoogleDriveFileId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("://") || trimmed.includes("/")) {
    return false;
  }
  return /^[A-Za-z0-9_-]{10,}$/.test(trimmed);
}

function parseLocalMediaRef(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith(LOCAL_MEDIA_PREFIX)) {
    return null;
  }
  const objectKey = trimmed.slice(LOCAL_MEDIA_PREFIX.length).replace(/^\/+/, "");
  return objectKey || null;
}

/** The api's classifier, unchanged. */
export function classifyStoredMediaValue(value: unknown): StoredMediaKind {
  if (value == null) {
    return "empty";
  }
  const trimmed = String(value).trim();
  if (!trimmed) {
    return "empty";
  }
  if (parseGcsPublicUrl(trimmed)) {
    return "gcs";
  }
  if (parseLocalMediaRef(trimmed)) {
    return "local";
  }
  if (isLegacyGoogleDriveFileId(trimmed)) {
    return "drive_id";
  }
  return "other";
}

/** The production R2 public media origin (PRODUCTION_ORIGINS.media). */
export const R2_MEDIA_ORIGIN = "https://media.gogocash.co";

export const MEDIA_KINDS = ["empty", "r2", "gcs", "local", "drive_id", "other"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
/** Every kind but empty and r2: a value that names no canonical R2 object. */
export const DANGLING_KINDS: readonly MediaKind[] = ["gcs", "local", "drive_id", "other"];

/** parseR2PublicUrl under R2_MEDIA_ORIGIN, then isCanonicalObjectKey on its key. */
function isCanonicalR2Ref(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed.startsWith(`${R2_MEDIA_ORIGIN}/`)) return false;
  const objectKey = trimmed.slice(R2_MEDIA_ORIGIN.length + 1).replace(/^\/+/, "");
  return (
    objectKey.length > 0 &&
    !objectKey.includes("\\") &&
    !objectKey.split("/").some((segment) => segment === "." || segment === "..")
  );
}

/** The api's kind, with a canonical R2 ref split out of `other` as `r2`. */
export function mediaKindOf(value: string | null): MediaKind {
  const kind = classifyStoredMediaValue(value);
  return kind === "other" && value !== null && isCanonicalR2Ref(value) ? "r2" : kind;
}
