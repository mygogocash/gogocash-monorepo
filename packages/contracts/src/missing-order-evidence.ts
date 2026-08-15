/**
 * Canonical constraints on missing-order (Missing Conversions) claim evidence.
 *
 * Three numbers used to disagree (#1861): the customer app promised "up to 5
 * images, 5 MB each" in its copy and truncated its picker at 5, while the API's
 * multer interceptor accepted 10 files and the shared media budget allowed
 * 10 MB each — and nothing bound them together. This module is the single place
 * the ceiling is declared.
 *
 * The stricter pair wins. The app's 5/5 is what a member has already been told
 * in writing, and a server that quietly accepts more than the client offers is a
 * capability only a hand-rolled request can reach — which is precisely the
 * caller you do not want holding the larger budget.
 *
 * The API keeps a runtime copy in
 * `apps/api/src/offer/missing-order-evidence.constraints.ts` because its
 * SWC-built runtime cannot load this source-consumed package (same reason
 * `GUEST_AFF_SUB` and `QUEST_MEDIA_SLOTS` live twice). Parity is enforced by
 * `apps/api/src/offer/missing-order-evidence.contract-parity.spec.ts`.
 *
 * NOTE ON SCOPE: evidence upload is currently fenced off end to end pending
 * malware scanning, which does not exist in this repo. These constraints are the
 * shape gate, not a safety verdict — a declared mime type is a client-supplied
 * label, not proof of content. Nothing here substitutes for the scan that must
 * land before the fence is lifted.
 */

/** Maximum evidence images per claim. Matches the customer app's picker cap. */
export const MISSING_ORDER_EVIDENCE_MAX_FILES = 5;

/** Maximum bytes per evidence image. Matches the customer app's stated limit. */
export const MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Accepted evidence content types.
 *
 * Deliberately a short allowlist rather than an `image/` prefix test. Evidence
 * lands in a private media folder that `image-optimizer.service` explicitly
 * skips, so these bytes are never decoded or re-encoded by anything — the only
 * consumer is an admin streaming the object back to review a claim. Under those
 * conditions `image/svg+xml` is not a picture, it is markup with script in it,
 * and a prefix test would wave it straight through.
 *
 * `image/jpg` is a non-standard label some device pickers still emit for an
 * ordinary JPEG. It is accepted on purpose: it carries no capability that
 * `image/jpeg` does not, and refusing it would bounce a genuine receipt over a
 * client bug the member cannot do anything about.
 *
 * HEIC/HEIF (founder-accepted recommendation 2026-08-15, #1861 slice 3):
 * DROPPED, reversibly. The deployed prebuilt sharp/libvips cannot decode
 * HEVC-compressed HEIC (the codec is patent-encumbered and not bundled), so an
 * accepted `image/heic` iPhone receipt would 400 at the decode step and — the
 * server path being all-or-nothing per claim — bounce the WHOLE claim.
 * Refusing the label up front yields a per-file `mime_mismatch` the client can
 * explain instead of a dead claim. TO RESTORE: re-add "image/heic" and
 * "image/heif" here, in the API runtime copy
 * (`apps/api/src/offer/missing-order-evidence.constraints.ts` — the parity
 * spec fails until both agree), and restore the HEIF `ftyp`-brand branch in
 * `apps/api/src/media/image-optimizer.service.ts` — when the native picker
 * (which converts HEIC→JPEG on pick) ships.
 */
export const MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
] as const;

export type MissingOrderEvidenceMimeType =
  (typeof MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES)[number];

/**
 * Machine-parseable marker on every per-file evidence rejection (#1861
 * slice 3). The HTTP payload keeps its human `message` unchanged and carries
 * this code beside it, so clients branch on structure instead of parsing
 * prose.
 */
export const MISSING_ORDER_EVIDENCE_REJECTED_CODE = "EVIDENCE_FILE_REJECTED";

/**
 * Stable per-file rejection kinds. The client maps these to copy; the human
 * `message` string is never the contract.
 *
 * - `mime_mismatch` — the declared type is off the allowlist, or the bytes do
 *   not match the declared type (magic-byte check);
 * - `unreadable` — the file arrived empty or the decoder could not read it;
 * - `too_large` — over the per-file byte budget (HTTP 413, unchanged);
 * - `too_many` — past the per-claim file-count ceiling.
 */
export const MISSING_ORDER_EVIDENCE_REJECTION_REASONS = [
  "mime_mismatch",
  "unreadable",
  "too_large",
  "too_many",
] as const;

export type MissingOrderEvidenceRejectionReason =
  (typeof MISSING_ORDER_EVIDENCE_REJECTION_REASONS)[number];

export function isMissingOrderEvidenceRejectionReason(
  value: unknown,
): value is MissingOrderEvidenceRejectionReason {
  return (
    typeof value === "string" &&
    (MISSING_ORDER_EVIDENCE_REJECTION_REASONS as readonly string[]).includes(
      value,
    )
  );
}

/**
 * Shape of the 400/413 body a per-file evidence rejection carries. `message`
 * is the unchanged human string (already shown verbatim by older clients);
 * `file` is the member's original filename; `reason` is the stable kind above.
 */
export type MissingOrderEvidenceRejectionPayload = {
  message: string;
  code: typeof MISSING_ORDER_EVIDENCE_REJECTED_CODE;
  file: string;
  reason: MissingOrderEvidenceRejectionReason;
};

/**
 * Reduce a raw multipart content type to its bare, comparable form.
 *
 * A part header may arrive cased differently or carrying parameters
 * (`image/jpeg; charset=binary`); both describe an accepted type and must not
 * fall through to a refusal.
 */
function normalizeMimeType(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.split(";")[0].trim().toLowerCase();
}

export function isMissingOrderEvidenceMimeType(
  value: unknown,
): value is MissingOrderEvidenceMimeType {
  const normalized = normalizeMimeType(value);
  return (
    normalized !== "" &&
    (MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES as readonly string[]).includes(
      normalized,
    )
  );
}
