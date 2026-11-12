/**
 * Store orders in the address (#5707 S13).
 *
 * The route is `/catalog/orders`. Status is one of the fixed filter words.
 * Show writes `size` only for 10 or 50. `page` and `open` belong to
 * `useAddressView`. A search (an order number or a member) stays in the page.
 *
 * A bad `open` is stripped by `useAddressView`. This correction never names
 * `open`: copying that strip hides a mutant.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

import { ORDER_STATUS_FILTERS, type OrderStatusFilter } from "./orderModel";

const STATUS_KEY = "status";
const SIZE_KEY = "size";

const WRITTEN_STATUS = ORDER_STATUS_FILTERS.flatMap((option) =>
  option.value === "all" ? [] : [option.value],
);

/** The status word in the address. Anything else, including `all`, reads as all. */
export function parseStoreOrderStatus(
  params: URLSearchParams,
): OrderStatusFilter {
  const raw = params.get(STATUS_KEY);
  return WRITTEN_STATUS.find((status) => status === raw) ?? "all";
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseStoreOrderPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function storeOrderPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/**
 * A status change as a patch. `all` omits `status`. The page goes back to 1.
 * The open order stays: the list drops `open` only when that order is gone.
 */
export function storeOrderStatusPatch(status: OrderStatusFilter): {
  status: OrderStatusFilter | null;
  page: null;
} {
  return { status: status === "all" ? null : status, page: null };
}

/** A page change as a patch. Page 1 is omitted. The open order stays. */
export function storeOrderPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/**
 * A Show change as a patch. 25 is omitted, and the page goes back to 1.
 * The open order stays until the loaded list leaves it out.
 */
export function storeOrderSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: storeOrderPageSizeParam(size), page: null };
}

/**
 * A rewrite when `status` or `size` is present and not a value this page
 * would write. A missing key, and every other key (`page`, `open`, a search),
 * is left alone. `size=25` and `status=all` are present only when something
 * else wrote them.
 */
export function storeOrdersViewCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const patch: Record<string, null> = {};
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = storeOrderPageSizeParam(parseStoreOrderPageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = null;
  }
  if (params.has(STATUS_KEY)) {
    const raw = params.get(STATUS_KEY);
    const status = parseStoreOrderStatus(params);
    if (status === "all" || raw !== status) patch[STATUS_KEY] = null;
  }
  return patch;
}
