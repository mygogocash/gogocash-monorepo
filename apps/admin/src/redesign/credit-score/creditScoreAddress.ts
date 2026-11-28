/**
 * Credit score in the address (#5707 S13).
 *
 * The address holds `page`, `size` and the open member's id. The tier filter
 * stays in the page's own state (founder decision 28 Nov 2026, 1B), so an old
 * link's `tier` is removed and never read. Show writes `size` only for 10 or
 * 50. A member id is the kit's id shape. `page` and `open` belong to
 * `useAddressView`. Search words and the score boxes stay out of the address:
 * the list shows names, emails and a typed range.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

const TIER_KEY = "tier";
const SIZE_KEY = "size";
const OPEN_KEY = "open";

/** The kit's record id. A space or an email is not one. */
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseCreditPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function creditPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A page change as a patch. Page 1 is omitted. The open member stays. */
export function creditPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/**
 * A Show change as a patch. 25 is omitted, and the page goes back to 1.
 * The open member stays until the new list leaves it out.
 */
export function creditSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: creditPageSizeParam(size), page: null };
}

/**
 * A rewrite when `tier` is present at all, or `size` or `open` is present and
 * not a value this page would write. A missing key, and every other key, is
 * left alone. `size=25` is present only when something else wrote it. Score
 * from and to are not this page's keys.
 */
export function creditScoreCorrection(
  params: URLSearchParams,
): Record<string, string | number | null> {
  const patch: Record<string, string | number | null> = {};
  if (params.has(TIER_KEY)) patch[TIER_KEY] = null;
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = creditPageSizeParam(parseCreditPageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = written;
  }
  if (params.has(OPEN_KEY) && !RECORD_ID.test(params.get(OPEN_KEY) ?? "")) {
    patch[OPEN_KEY] = null;
  }
  return patch;
}
