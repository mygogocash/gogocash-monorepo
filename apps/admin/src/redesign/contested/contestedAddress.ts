/**
 * MyCashback contested in the address (#5707 S13).
 *
 * The route is `/users/mycashback/contested`. Show writes `size` only for
 * 10 or 50. `page` and `open` belong to `useAddressView`. A search (an
 * account id, an email, a buyer id or a phone) stays in the page: it is a
 * logged personal-data read. An inbound `search` is removed.
 *
 * A bad `open` is stripped by `useAddressView`. This correction never names
 * `open`: copying that strip hides a mutant.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

const SIZE_KEY = "size";
const SEARCH_KEY = "search";

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseContestedPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function contestedPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A page change as a patch. Page 1 is omitted. The open account stays. */
export function contestedPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/**
 * A Show change as a patch. 25 is omitted, and the page goes back to 1.
 * The open account stays until the loaded list leaves it out.
 */
export function contestedSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: contestedPageSizeParam(size), page: null };
}

/**
 * A rewrite when `size` is present and not a value this page would write,
 * or when `search` is present. A missing key, and every other key (`page`,
 * `open`, a key this page does not own), is left alone. `size=25` is
 * present only when something else wrote it.
 */
export function contestedViewCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const patch: Record<string, null> = {};
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = contestedPageSizeParam(parseContestedPageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = null;
  }
  if (params.has(SEARCH_KEY)) patch[SEARCH_KEY] = null;
  return patch;
}
