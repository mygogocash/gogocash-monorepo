/**
 * #2263 — the curation-status scope on the Brands (offers) list.
 *
 * The vocabulary is the API's `OfferStatus`
 * (`apps/api/src/offer/schemas/offer.schema.ts`), which `GET /offer/admin`
 * already accepts as a `status` query param and documents as an enum on the
 * controller. This file exists so the console can put that filter in the URL,
 * which is what makes an awaiting-review view linkable — the ops alert emails
 * one.
 *
 * Unlike the market vocabulary this is NOT derived from `@gogocash/contracts`:
 * offer status is not in the contracts package. The three values are the whole
 * schema enum, so a copy here is the second copy, not the fourth. If a fourth
 * status is ever added on the API side nothing turns red here — that is the
 * same exposure `withdrawStatusFilter.ts` carries, and the fix for both is to
 * lift the union into contracts rather than to fence one console list.
 */

export const OFFER_STATUS_FILTERS = [
  "pending_review",
  "approved",
  "rejected",
] as const;

export type OfferStatusFilter = (typeof OFFER_STATUS_FILTERS)[number];

/**
 * Operator wording, not the database value.
 *
 * The ops-alert restructure made the same move in the email
 * (`ops-alert-event.catalog.ts`): "pending_review" is a column value, and the
 * person most likely to be reading this joined last week.
 */
const STATUS_LABEL: Record<OfferStatusFilter, string> = {
  pending_review: "Awaiting review",
  approved: "Approved",
  rejected: "Rejected",
};

/**
 * Options for the shared status <select>. Empty value means "no filter".
 *
 * "All review statuses", not "All statuses": the table already has a Status
 * column, and that one means Live/Hidden visibility
 * (`offerVisibilityStatusLabel`). An operator arriving from the ops-alert deep
 * link reads a list they believe is awaiting review while every row's Status
 * cell says "Live" — two true statements that look like a contradiction.
 */
export const OFFER_STATUS_FILTER_OPTIONS = [
  { value: "", label: "All review statuses" },
  ...OFFER_STATUS_FILTERS.map((value) => ({
    value,
    label: STATUS_LABEL[value],
  })),
] as const;

export function parseOfferStatusFilter(
  value: string | null | undefined,
): OfferStatusFilter | undefined {
  const normalized = value?.trim().toLowerCase();
  return OFFER_STATUS_FILTERS.includes(normalized as OfferStatusFilter)
    ? (normalized as OfferStatusFilter)
    : undefined;
}

/**
 * Rewrite the current query string with a new status so the filtered view is
 * linkable and survives a refresh.
 *
 * Pagination is reset for the reason `pathWithMarket` resets it: page 3 of the
 * full catalogue is not page 3 of the awaiting-review list, and carrying it
 * over drops the operator onto an empty page that reads as "there is nothing
 * to review".
 */
export function pathWithOfferStatus(
  pathname: string,
  currentSearch: string | URLSearchParams,
  status: OfferStatusFilter | undefined,
): string {
  const params =
    typeof currentSearch === "string"
      ? new URLSearchParams(
          currentSearch.startsWith("?")
            ? currentSearch.slice(1)
            : currentSearch,
        )
      : new URLSearchParams(currentSearch);
  if (status) params.set("status", status);
  else params.delete("status");
  params.delete("page");
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/**
 * True when the URL carries a `status` value this console cannot filter by.
 *
 * The mirror of `hasInvalidMarketParam`. Parsing already drops the value from
 * the QUERY, but leaving the token in the address bar shows a full, unfiltered
 * table under a URL that claims otherwise — and sharing that link propagates
 * the claim.
 */
export function hasInvalidOfferStatusParam(
  value: string | null | undefined,
): boolean {
  const raw = value?.trim();
  if (!raw) return false;
  return parseOfferStatusFilter(raw) === undefined;
}

/**
 * Deep link into Brands Management scoped to one curation status.
 *
 * The path the offers ops-alert CTA points at. Kept next to the parser so the
 * link and the thing that reads it cannot drift apart.
 */
export function brandsListHref(status?: OfferStatusFilter): string {
  return status ? `/brands?status=${status}` : "/brands";
}
