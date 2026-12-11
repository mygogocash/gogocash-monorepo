/**
 * The Coupons list in the address (#5707 S13).
 *
 * The route is `/coupon`. The pressed frame is `frame`, one of three fixed
 * words. Show writes `size` only for 10 or 50. `page` and the open coupon's
 * id (`open`, the numbers panel) belong to `useAddressView`. The search (a
 * brand, name or code) and the Brand filter (a brand name) stay in the page.
 * Add and Edit stay in the page too: they hold a form, not a view.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

import type { CouponFrameKey } from "./couponsModel";

const FRAME_KEY = "frame";
const SIZE_KEY = "size";

export const COUPON_FRAME_WORDS: readonly CouponFrameKey[] = [
  "live",
  "starts-later",
  "ended",
];

/** The frame word in the address, or none. Anything else reads as none. */
export function parseCouponsFrame(
  params: URLSearchParams,
): CouponFrameKey | null {
  const raw = params.get(FRAME_KEY);
  return COUPON_FRAME_WORDS.find((word) => word === raw) ?? null;
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseCouponsPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function couponsPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A frame change as a patch. No frame omits `frame`. The page goes back to 1. */
export function couponsFramePatch(frame: CouponFrameKey | null): {
  frame: CouponFrameKey | null;
  page: null;
} {
  return { frame, page: null };
}

/** A page change as a patch. Page 1 is omitted. */
export function couponsPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/** A Show change as a patch. 25 is omitted, and the page goes back to 1. */
export function couponsSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: couponsPageSizeParam(size), page: null };
}

/** Clear filters: the frame goes, and so does the page. */
export function couponsClearPatch(): { frame: null; page: null } {
  return { frame: null, page: null };
}

/**
 * A rewrite when `frame` or `size` is present and not a value this page
 * would write. A missing key, and every other key (`page`, `open`), is left
 * alone. `size=25` is present only when something else wrote it.
 */
export function couponsViewCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const patch: Record<string, null> = {};
  if (params.has(FRAME_KEY) && parseCouponsFrame(params) === null) {
    patch[FRAME_KEY] = null;
  }
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = couponsPageSizeParam(parseCouponsPageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = null;
  }
  return patch;
}
