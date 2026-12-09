/**
 * Coupon insight in the address (#5707 S13): `page` belongs to
 * `useAddressView`; Show writes `size` only for 10 or 50.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

const SIZE_KEY = "size";

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function readInsightPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

function sizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A page change as a patch. Page 1 is omitted. */
export function insightPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/** A Show change as a patch: 25 is omitted, and the page goes back to 1. */
export function insightSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: sizeParam(size), page: null };
}

/** Drops a `size` this page would never write (`size=25`, `size=7`). */
export function insightSizeCorrection(
  params: URLSearchParams,
): Record<string, null> {
  if (!params.has(SIZE_KEY)) return {};
  const written = sizeParam(readInsightPageSize(params));
  return written === null || String(written) !== params.get(SIZE_KEY)
    ? { [SIZE_KEY]: null }
    : {};
}
