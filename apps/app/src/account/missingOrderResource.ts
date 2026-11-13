import {
  MISSING_ORDER_ALREADY_CLAIMED_CODE,
  MISSING_ORDER_ALREADY_TRACKED_CODE,
  MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES,
  type MissingOrderClaim,
  type MissingOrderTrackedStatus,
} from "@gogocash/contracts";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { ApiError } from "@mobile/api/client";
import {
  resolveMobileSessionAccountScope,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { isMissingOrderEvidenceUploadEnabled } from "@mobile/config/featureFlags";

export const MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE =
  "Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.";

export type MissingOrderSubmission = {
  amount: string;
  apiUrl: string;
  /**
   * #1861 slice 2 — `file` carries the picked bytes on web (a real File/Blob
   * from the picker's `<input type="file">`). It is optional because the
   * metadata-only path never has one; a files entry WITHOUT it cannot be
   * uploaded (see submitMissingOrderWithEvidence) — the native descriptor path
   * is a separate store-build slice.
   */
  files: readonly { name: string; uri: string; file?: Blob }[];
  note: string;
  offerId: string;
  orderId: string;
  purchaseDate: string;
  requestIdentity: MobileSessionIdentity;
};

// Customer-visible subset of the canonical claim contract (#19 P4-1): derived
// via Pick so the fields cannot drift from @gogocash/contracts.
export type CustomerMissingOrderClaim = Pick<
  MissingOrderClaim,
  | "id"
  | "merchantName"
  | "orderId"
  | "orderAmount"
  | "currency"
  | "purchaseDate"
  | "remarks"
  | "status"
  | "submittedDate"
  | "resolvedAt"
  | "rejectionReasonType"
>;

export type CustomerMissingOrderPage = {
  data: CustomerMissingOrderClaim[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

/**
 * The UI's word for "no status filter".
 *
 * It must never reach the API: the backend compares `status` against the four real claim
 * statuses, so "all" would match nothing and hand the member an empty list that looks
 * like a real answer. `listMissingOrders` drops it, and a test holds that.
 */
export const MISSING_ORDER_STATUS_ANY = "all";

/**
 * Search / Status / Date Range on the claim list (founder call 2026-08-14).
 *
 * Applied by the SERVER, not in the app. This list is paginated by the API, so filtering
 * the fetched page would search ten rows out of fifty-two — and report "no rejected
 * claims" to a member who has twelve.
 */
export type MissingOrderListFilters = {
  /** Inclusive lower bound on purchase date, `YYYY-MM-DD`. */
  dateFrom?: string;
  /** Inclusive upper bound on purchase date, `YYYY-MM-DD`. */
  dateTo?: string;
  page?: number;
  search?: string;
  /** A claim status, or `MISSING_ORDER_STATUS_ANY` for no filter. */
  status?: string;
};

export type MissingOrderListRequest = MissingOrderListFilters & {
  apiUrl: string;
  requestIdentity: MobileSessionIdentity;
  limit?: number;
};

/**
 * Cache key for one member's claim list.
 *
 * The account scope keeps one member's claims out of another's cache. The FILTERS are in
 * the key for a different reason: React Query serves a cached result whenever the key
 * matches, so a key that ignored them would re-render the same cached page when the
 * member picked "Rejected" — the filter appearing to do nothing, with no error anywhere.
 */
export function resolveMissingOrderHistoryQueryKey(
  apiUrl: string,
  requestIdentity: MobileSessionIdentity,
  filters: MissingOrderListFilters = {},
) {
  return [
    "missing-orders",
    apiUrl,
    resolveMobileSessionAccountScope(requestIdentity) ?? "anon",
    // Normalised so two spellings of the same request share a cache entry: an absent
    // filter and an empty one are the same query, and would otherwise refetch.
    {
      dateFrom: filters.dateFrom ?? "",
      dateTo: filters.dateTo ?? "",
      page: filters.page ?? 1,
      search: filters.search ?? "",
      status: filters.status ?? MISSING_ORDER_STATUS_ANY,
    },
  ] as const;
}

const MISSING_ORDER_STATUS_LABELS: Record<
  CustomerMissingOrderClaim["status"],
  string
> = {
  // #3115 (owner decision 2 Oct 2026): Submitted (the member filed it) →
  // Reviewing (the team sent it to the partner) → Confirmed / Rejected, taken
  // from the partner's own record. Admin calls the second one "Sent to partner".
  pending: "Submitted",
  under_review: "Reviewing",
  approved: "Confirmed",
  rejected: "Rejected",
};

export function formatMissingOrderStatus(
  status: CustomerMissingOrderClaim["status"],
): string {
  return MISSING_ORDER_STATUS_LABELS[status];
}

/**
 * UX-13-AC05 — pull the claim reference out of a submit response. The API
 * answers a CustomerMissionOrderClaim (`id`); legacy shapes may carry `_id`.
 * Anything else yields null — the acknowledgment then omits the row rather
 * than inventing an identifier.
 */
export function readMissingOrderClaimId(response: unknown): string | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const record = response as Record<string, unknown>;
  for (const key of ["id", "_id"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return null;
}

/** The one claim body both transports send — metadata fields exactly as always. */
function buildMissingOrderFormData(payload: MissingOrderSubmission): FormData {
  const formData = new FormData();
  formData.append("offer_id", payload.offerId);
  formData.append("orderId", payload.orderId);
  formData.append("purchaseDate", payload.purchaseDate);
  formData.append("note", payload.note);
  formData.append("amount", payload.amount);
  return formData;
}

export async function submitMissingOrder(
  payload: MissingOrderSubmission,
): Promise<unknown> {
  if (payload.files.length > 0) {
    // #1861 slice 2 — the client fence, now flag-shaped: with
    // EXPO_PUBLIC_MISSING_ORDER_EVIDENCE off (the default) evidence still fails
    // closed with the exact 503 the screen already maps; with it on, the same
    // atomic claim rides the progress-capable path below.
    if (!isMissingOrderEvidenceUploadEnabled()) {
      throw new ApiError(MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE, 503);
    }
    return submitMissingOrderWithEvidence(payload).promise;
  }
  const client = await getSharedMobileApiClient(payload.apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }

  return client.postFormData(
    "/offer/saveMissingOrder",
    buildMissingOrderFormData(payload),
    {
      expectedSessionIdentity: payload.requestIdentity,
    },
  );
}

export type MissingOrderSubmissionHandle = {
  /**
   * Resolves/rejects exactly like submitMissingOrder. A member-initiated
   * abort() rejects with an error whose `name === "AbortError"` — a DISTINCT
   * outcome callers must not render as a failure.
   */
  promise: Promise<unknown>;
  /** Cancels the in-flight upload; safe to call at any time, any number of times. */
  abort: () => void;
};

/**
 * #1861 slice 2 — the evidence-carrying claim submit. ONE atomic multipart
 * request: the server (slice 1) re-encodes every image and 400s the WHOLE
 * claim if any file fails, so there is no per-file result to report — the
 * progress callback is aggregate for the request body.
 *
 * Every file is appended under `documents`, the exact field name the server's
 * FilesInterceptor reads.
 */
export function submitMissingOrderWithEvidence(
  payload: MissingOrderSubmission,
  handlers: {
    onUploadProgress?: (loaded: number, total: number) => void;
  } = {},
): MissingOrderSubmissionHandle {
  const controller = new AbortController();
  const promise = (async () => {
    if (payload.files.length > 0 && !isMissingOrderEvidenceUploadEnabled()) {
      // Same fence, same copy, no matter which resource entry a caller used:
      // the flag is the only thing that may open this path.
      throw new ApiError(MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE, 503);
    }
    const client = await getSharedMobileApiClient(payload.apiUrl);
    if (!client) {
      throw new Error("No mobile session store is available.");
    }

    const formData = buildMissingOrderFormData(payload);
    for (const file of payload.files) {
      // Web-first (slice 2): the picker hands over real File objects. The
      // native descriptor path ({ uri, name, type }) is slice 3's store-build
      // work; refusing with the same fence beats uploading "[object Object]"
      // as evidence.
      if (!file.file) {
        throw new ApiError(MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE, 503);
      }
      formData.append("documents", file.file, file.name);
    }

    return client.postFormDataWithProgress("/offer/saveMissingOrder", formData, {
      expectedSessionIdentity: payload.requestIdentity,
      onUploadProgress: handlers.onUploadProgress,
      signal: controller.signal,
    });
  })();

  return {
    abort: () => controller.abort(),
    promise,
  };
}

/**
 * #1861 slice 3 — the per-file rejection contract
 * (packages/contracts/src/missing-order-evidence.ts). The server refuses the
 * WHOLE claim with 400 { message, code: 'EVIDENCE_FILE_REJECTED', file,
 * reason }: nothing is stored, so the app may mark exactly ONE chip failed —
 * the named file — and must never invent per-file success for the rest.
 */
export const MISSING_ORDER_EVIDENCE_REJECTED_CODE = "EVIDENCE_FILE_REJECTED";

export const MISSING_ORDER_EVIDENCE_REJECTION_REASONS = [
  "mime_mismatch",
  "unreadable",
  "too_large",
  "too_many",
] as const;

export type MissingOrderEvidenceRejectionReason =
  (typeof MISSING_ORDER_EVIDENCE_REJECTION_REASONS)[number];

export type MissingOrderEvidenceRejection = {
  /** The one file the server named — matched against the chip's file name. */
  file: string;
  /** The server's own sentence, already shown by the aggregate banner. */
  message: string;
  reason: MissingOrderEvidenceRejectionReason;
};

// Member-facing copy per stable reason kind. English is the tc() key (the
// locale catalogs translate it); numbers stay aligned with the shared
// constraints in @gogocash/contracts (5 images, 5 MB each).
const MISSING_ORDER_EVIDENCE_REJECTION_REASON_COPY: Record<
  MissingOrderEvidenceRejectionReason,
  string
> = {
  mime_mismatch: "This file's contents don't match its image type.",
  too_large: "This image is larger than 5 MB.",
  too_many: "This claim can include at most 5 images.",
  unreadable: "This image could not be opened as a picture.",
};

export function formatMissingOrderEvidenceRejectionReason(
  reason: MissingOrderEvidenceRejectionReason,
): string {
  return MISSING_ORDER_EVIDENCE_REJECTION_REASON_COPY[reason];
}

/**
 * Recover the per-file rejection from a failed evidence submit, or null.
 *
 * The transport keeps only the validated `code` on ApiError, so `file` and
 * `reason` must ride as the payload's own fields on the error object itself or
 * on its `cause` — this reader is the ONE seam the passthrough has to satisfy.
 * Anything it cannot fully parse (today's transport included, which still
 * drops both fields) returns null, and the screen keeps its existing
 * aggregate-error + Try again behaviour with no chip marking.
 */
export function readMissingOrderEvidenceRejection(
  error: unknown,
): MissingOrderEvidenceRejection | null {
  if (
    !(error instanceof ApiError) ||
    error.code !== MISSING_ORDER_EVIDENCE_REJECTED_CODE
  ) {
    return null;
  }
  const carriers: unknown[] = [error, (error as { cause?: unknown }).cause];
  for (const carrier of carriers) {
    if (!carrier || typeof carrier !== "object") continue;
    const file = (carrier as { file?: unknown }).file;
    const reason = (carrier as { reason?: unknown }).reason;
    if (
      typeof file === "string" &&
      file.trim() !== "" &&
      typeof reason === "string" &&
      (MISSING_ORDER_EVIDENCE_REJECTION_REASONS as readonly string[]).includes(
        reason,
      )
    ) {
      return {
        file,
        message: error.message,
        reason: reason as MissingOrderEvidenceRejectionReason,
      };
    }
  }
  return null;
}

export function mapBrandCatalogToMissingOrderShops(
  brands: readonly { id: string; name: string }[],
): { id: string; label: string }[] {
  const shops = brands.map((brand) => ({ id: brand.id, label: brand.name }));
  return [...shops, { id: "other", label: "Other (enter brand name)" }];
}

export async function listMissingOrders(
  request: MissingOrderListRequest,
): Promise<CustomerMissingOrderPage> {
  const client = await getSharedMobileApiClient(request.apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }

  const status =
    request.status && request.status !== MISSING_ORDER_STATUS_ANY
      ? request.status
      : undefined;

  return client.post<CustomerMissingOrderPage>(
    "/offer/missing-order",
    {
      page: request.page ?? 1,
      limit: request.limit ?? 10,
      search: request.search ?? "",
      // Spread so an unset filter is ABSENT rather than sent as "". The API drops values
      // it cannot parse, but a caller that passes no filter must post exactly the body it
      // posted before this change existed.
      ...(status ? { status } : {}),
      ...(request.dateFrom ? { dateFrom: request.dateFrom } : {}),
      ...(request.dateTo ? { dateTo: request.dateTo } : {}),
    },
    undefined,
    { expectedSessionIdentity: request.requestIdentity },
  );
}

/*
 * #3094 — repeat claims. The API refuses a claim for an order the member
 * already has as a conversion (MISSING_ORDER_ALREADY_TRACKED, with the
 * closed-set tracked status) or already claimed (MISSING_ORDER_ALREADY_CLAIMED).
 * English is the tc() key; mobile-overlay.{en,th,vi}.json translate it.
 */
const MISSING_ORDER_ALREADY_TRACKED_COPY: Record<
  MissingOrderTrackedStatus,
  string
> = {
  approved: "We already tracked this order. Its cashback is in your Wallet.",
  pending:
    "We already tracked this order. It is waiting for the shop's confirmation.",
  rejected:
    "We already tracked this order, but the shop did not approve it, so a claim cannot change it.",
};
const MISSING_ORDER_ALREADY_TRACKED_FALLBACK_COPY =
  "We already tracked this order. You can follow it in your Wallet.";
const MISSING_ORDER_ALREADY_CLAIMED_COPY =
  "You already filed a claim for this order.";

/**
 * True for the two repeat-claim refusals. Filing the same order again cannot
 * succeed, so the screen offers no retry for them.
 */
export function isMissingOrderRepeatClaimError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES as readonly string[]).includes(
      error.code ?? "",
    )
  );
}

function formatMissingOrderRepeatClaim(error: ApiError): string | null {
  if (error.code === MISSING_ORDER_ALREADY_CLAIMED_CODE) {
    return MISSING_ORDER_ALREADY_CLAIMED_COPY;
  }
  if (error.code !== MISSING_ORDER_ALREADY_TRACKED_CODE) return null;
  return error.trackedStatus
    ? MISSING_ORDER_ALREADY_TRACKED_COPY[error.trackedStatus]
    : MISSING_ORDER_ALREADY_TRACKED_FALLBACK_COPY;
}

export function formatMissingOrderApiError(error: unknown): string {
  if (error instanceof ApiError) {
    const repeatClaim = formatMissingOrderRepeatClaim(error);
    if (repeatClaim) return repeatClaim;
    return error.status > 0
      ? `HTTP ${error.status}: ${error.message}`
      : error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Could not submit the missing conversion.";
}

/*
 * Owner decision, 13 Nov 2026 (claim form round 2): a refused claim shows one
 * short line that says what to fix, never "HTTP 400: …". Each rule reads the
 * server's own words (apps/api/src/offer/missing-order-claim-fields.ts and
 * OfferService.saveMissingOrder). A refusal naming several fields shows the
 * one the server names first. Where the form cannot
 * help, the line points to the LINE chat. English is the tc() key;
 * mobile-overlay.{en,th,vi}.json translate it.
 */
const MISSING_ORDER_SUBMIT_FALLBACK_COPY =
  "Try sending again, or chat with our team on LINE.";
const HTTP_TOO_MANY_REQUESTS = 429;

const MISSING_ORDER_SUBMIT_REFUSAL_COPY: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly copy: string;
}> = [
  { pattern: /Order ID is required/i, copy: "Enter the order ID." },
  {
    pattern: /Order ID must be 100 characters or fewer/i,
    copy: "The order ID is over 100 characters. Check it again.",
  },
  {
    pattern: /Amount must be a number/i,
    copy: "Enter the amount as a number, such as 1250 or 1,250.50.",
  },
  { pattern: /Amount must be more than 0/i, copy: "Enter an amount above 0 baht." },
  {
    pattern: /Amount is too large/i,
    copy: "That amount is too high for one order. Check the number again.",
  },
  {
    pattern: /Note must be \d+ characters or fewer/i,
    copy: "A note can be up to 1,000 characters.",
  },
  {
    pattern: /Purchase date must be a real date/i,
    copy: "Pick the purchase date from the calendar.",
  },
  {
    pattern: /Purchase date cannot be in the future/i,
    copy: "Pick today or an earlier day.",
  },
  {
    pattern: /Purchase date must be within the last \d+ days/i,
    copy: "This order is past 85 days. Chat with our team on LINE and we'll look into it.",
  },
  {
    pattern:
      /missing a display name|missing canonical provider details|^Offer \S+ not found/i,
    copy: "Claims for this store go through our team. Chat with us on LINE.",
  },
];

function firstMatchingRefusal(message: string): string | null {
  let first: { index: number; copy: string } | null = null;
  for (const { pattern, copy } of MISSING_ORDER_SUBMIT_REFUSAL_COPY) {
    const match = pattern.exec(message);
    if (match && (first === null || match.index < first.index)) {
      first = { index: match.index, copy };
    }
  }
  return first?.copy ?? null;
}

export function formatMissingOrderSubmitError(error: unknown): string {
  if (!(error instanceof ApiError)) return MISSING_ORDER_SUBMIT_FALLBACK_COPY;
  const repeatClaim = formatMissingOrderRepeatClaim(error);
  if (repeatClaim) return repeatClaim;
  if (error.status === HTTP_TOO_MANY_REQUESTS) {
    return "Several tries in a row. Wait 1 minute, then try again.";
  }
  return firstMatchingRefusal(error.message) ?? MISSING_ORDER_SUBMIT_FALLBACK_COPY;
}
