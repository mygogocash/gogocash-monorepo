import type { MissingOrderClaim } from "@gogocash/contracts";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { ApiError } from "@mobile/api/client";
import {
  resolveMobileSessionAccountScope,
  type MobileSessionIdentity,
} from "@mobile/auth/session";

export const MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE =
  "Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.";

export type MissingOrderSubmission = {
  amount: string;
  apiUrl: string;
  files: readonly { name: string; uri: string }[];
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
  pending: "Pending",
  under_review: "Under review",
  approved: "Approved",
  rejected: "Rejected",
};

export function formatMissingOrderStatus(
  status: CustomerMissingOrderClaim["status"],
): string {
  return MISSING_ORDER_STATUS_LABELS[status];
}

export async function submitMissingOrder(
  payload: MissingOrderSubmission,
): Promise<unknown> {
  if (payload.files.length > 0) {
    throw new ApiError(MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE, 503);
  }
  const client = await getSharedMobileApiClient(payload.apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }

  const formData = new FormData();
  formData.append("offer_id", payload.offerId);
  formData.append("orderId", payload.orderId);
  formData.append("purchaseDate", payload.purchaseDate);
  formData.append("note", payload.note);
  formData.append("amount", payload.amount);

  return client.postFormData("/offer/saveMissingOrder", formData, {
    expectedSessionIdentity: payload.requestIdentity,
  });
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

export function formatMissingOrderApiError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.status > 0
      ? `HTTP ${error.status}: ${error.message}`
      : error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Could not submit the missing conversion.";
}
