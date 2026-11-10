/**
 * The referral payouts queue in the address (#5707 S13).
 *
 * `view` is the frame (`paid` is the default and is never written). `range`
 * is the period (`30D` is the default and is never written). `reason` is
 * Why not paid (`""` is any reason and is never written). `size` is Show
 * (10 or 50; 25 is never written). `page` and `open` belong to
 * `useAddressView`. Search words stay out of the address: an inbound
 * `?search=` fills the box until the applied words change.
 *
 * The open record is the row key the list already uses: a ledger id such as
 * `pay_1`, or an owed bonus id such as `b1`. A production bonus id is a
 * 24-hex Mongo id, and the hook accepts both shapes. This module does not
 * add a second gate. The panel needs the list row (the receipt loads by the
 * friend's id, not by this one), so a well-formed id that is not on the
 * current page is dropped by the page.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import { FILED_RANGES, type FiledRange } from "../ui/RangeToggle";
import {
  isPayoutView,
  reasonParam,
  type PayoutView,
} from "./referralPayoutsModel";

export const PAGE_SIZE_KEY = "size";

const VIEW_KEY = "view";
const RANGE_KEY = "range";
const REASON_KEY = "reason";
const PAYOUT_LIST_PATH = "/referral-payouts";
const DEFAULT_RANGE: FiledRange = "30D";

/** A frame other than Paid. Paid, missing and unknown read as the default. */
export function parsePayoutView(params: URLSearchParams): PayoutView | null {
  const raw = params.get(VIEW_KEY);
  if (raw == null) return null;
  const word = raw.trim().toLowerCase();
  if (word === "paid" || !isPayoutView(word)) return null;
  return word;
}

/** A filed window. Anything else, including a different case, reads as 30D. */
export function parsePayoutRange(params: URLSearchParams): FiledRange {
  const raw = params.get(RANGE_KEY);
  if (raw == null) return DEFAULT_RANGE;
  const word = raw.trim();
  return (FILED_RANGES as readonly string[]).includes(word)
    ? (word as FiledRange)
    : DEFAULT_RANGE;
}

/** A Why not paid reason. Anything else reads as any reason. */
export function parsePayoutReason(params: URLSearchParams): string {
  const raw = params.get(REASON_KEY);
  if (raw == null) return "";
  return reasonParam(raw.trim()) ?? "";
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parsePayoutPageSize(params: URLSearchParams): number {
  const raw = params.get(PAGE_SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
export function payoutPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE && PAGE_SIZE_OPTIONS.includes(size)
    ? size
    : null;
}

/**
 * The clean address for a frame. Defaults are omitted, and so are the page,
 * the open record and any search words. A view change pushes this, so Back
 * returns to the frame the admin left, with its window, reason and Show size.
 */
export function payoutListHref(
  view: PayoutView,
  range: FiledRange,
  reason: string,
  pageSize: number = DEFAULT_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  if (view !== "paid") params.set(VIEW_KEY, view);
  if (range !== DEFAULT_RANGE) params.set(RANGE_KEY, range);
  const why = reasonParam(reason);
  if (why) params.set(REASON_KEY, why);
  const size = payoutPageSizeParam(pageSize);
  if (size !== null) params.set(PAGE_SIZE_KEY, String(size));
  const query = params.toString();
  return query ? `${PAYOUT_LIST_PATH}?${query}` : PAYOUT_LIST_PATH;
}

/** A period change: the new window, page 1, and the bonus closed. */
export function payoutRangePatch(range: FiledRange): {
  range: FiledRange | null;
  page: null;
  open: null;
} {
  return {
    range: range === DEFAULT_RANGE ? null : range,
    page: null,
    open: null,
  };
}

/** A Why not paid change: the new reason, page 1, and the bonus closed. */
export function payoutReasonPatch(reason: string): {
  reason: string | null;
  page: null;
  open: null;
} {
  return {
    reason: reasonParam(reason) ?? null,
    page: null,
    open: null,
  };
}

/** A Show change: the new size, page 1, and the bonus closed. */
export function payoutShowPatch(size: number): {
  size: number | null;
  page: null;
  open: null;
} {
  return {
    [PAGE_SIZE_KEY]: payoutPageSizeParam(size),
    page: null,
    open: null,
  };
}

/**
 * Keys to rewrite so the address matches what we would write. `open` and
 * `search` are left alone: the page drops an id the current page cannot
 * show, and an inbound search fills the box until the words change.
 */
export function payoutViewCorrection(
  params: URLSearchParams,
): Record<string, string | number | null> {
  const patch: Record<string, string | number | null> = {};
  const rawView = params.get(VIEW_KEY);
  if (rawView !== null) {
    const view = parsePayoutView(params);
    if (rawView !== (view ?? "")) patch[VIEW_KEY] = view;
  }
  const rawRange = params.get(RANGE_KEY);
  if (rawRange !== null) {
    const range = parsePayoutRange(params);
    const written = range === DEFAULT_RANGE ? null : range;
    if (written === null || written !== rawRange) patch[RANGE_KEY] = written;
  }
  const rawReason = params.get(REASON_KEY);
  if (rawReason !== null) {
    const reason = parsePayoutReason(params);
    const written = reason === "" ? null : reason;
    if (written === null || written !== rawReason) patch[REASON_KEY] = written;
  }
  const rawSize = params.get(PAGE_SIZE_KEY);
  if (rawSize !== null) {
    const written = payoutPageSizeParam(parsePayoutPageSize(params));
    if (written === null || String(written) !== rawSize) {
      patch[PAGE_SIZE_KEY] = written;
    }
  }
  return patch;
}
