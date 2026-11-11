/**
 * User tracking links in the address (#5707 S13).
 *
 * The route is `/brands?tab=deeplink`. `tab` is the router's key, so every
 * write is a patch of the current href. Show writes `size` only for 10 or
 * 50. `page` and `open` belong to `useAddressView`. A search (a user id, an
 * email or a source) stays in the page.
 *
 * A bad `open` is stripped by `useAddressView`. This correction never names
 * `open`: copying that strip hides a mutant.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

const SIZE_KEY = "size";

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseTrackingPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function trackingPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A page change as a patch. Page 1 is omitted. The open link stays. */
export function trackingPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/**
 * A Show change as a patch. 25 is omitted, and the page goes back to 1.
 * The open link stays until the new list leaves it out.
 */
export function trackingSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: trackingPageSizeParam(size), page: null };
}

/**
 * A rewrite when `size` is present and not a value this page would write.
 * A missing key, and every other key (`tab`, `page`, `open`, a search), is
 * left alone. `size=25` is present only when something else wrote it.
 */
export function trackingLinksSizeCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const patch: Record<string, null> = {};
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = trackingPageSizeParam(parseTrackingPageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = null;
  }
  return patch;
}
