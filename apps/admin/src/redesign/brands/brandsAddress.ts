/**
 * The Brands list in the address (#5707 S13).
 *
 * The route is `/brands`, one country at a time (`country`, owned by the
 * country tabs). The status choice is `state`, one of five fixed words.
 * It is not named `status`: `?status=` on `/brands` opens today's link list
 * (`brandsTabView`). `programs=multi` is the one fixed word of the Programs
 * filter. Show writes `size` only for 10 or 50. `page` belongs to
 * `useAddressView`. A search (a brand, program or partner name) stays in the
 * page. Rows open on their own page, so no `open` key is used here.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

const STATE_KEY = "state";
const PROGRAMS_KEY = "programs";
const SIZE_KEY = "size";
const MULTI_WORD = "multi";

export const BRANDS_STATE_WORDS = [
  "live",
  "inactive",
  "pending_review",
  "hidden_by_partner",
  "cashback_not_allowed",
] as const;

export type BrandsStateWord = (typeof BRANDS_STATE_WORDS)[number];

/** The status word in the address, or none. Anything else reads as none. */
export function parseBrandsState(
  params: URLSearchParams,
): BrandsStateWord | null {
  const raw = params.get(STATE_KEY);
  return BRANDS_STATE_WORDS.find((word) => word === raw) ?? null;
}

/** True only for `programs=multi`. */
export function parseBrandsMulti(params: URLSearchParams): boolean {
  return params.get(PROGRAMS_KEY) === MULTI_WORD;
}

/** `size` written exactly as 10, 25 or 50. Anything else, or none, reads as 25. */
export function parseBrandsPageSize(params: URLSearchParams): number {
  const raw = params.get(SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for 25 or a size Show does not offer. */
function brandsPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(size)
    ? size
    : null;
}

/** A status change as a patch. No status omits `state`. The page goes back to 1. */
export function brandsStatePatch(state: BrandsStateWord | null): {
  state: BrandsStateWord | null;
  page: null;
} {
  return { state, page: null };
}

/** A Programs change as a patch. The page goes back to 1. */
export function brandsProgramsPatch(multi: boolean): {
  programs: typeof MULTI_WORD | null;
  page: null;
} {
  return { programs: multi ? MULTI_WORD : null, page: null };
}

/** A page change as a patch. Page 1 is omitted. */
export function brandsPagePatch(page: number): { page: number | null } {
  return { page: page > 1 ? page : null };
}

/** A Show change as a patch. 25 is omitted, and the page goes back to 1. */
export function brandsSizePatch(size: number): {
  size: number | null;
  page: null;
} {
  return { size: brandsPageSizeParam(size), page: null };
}

/** Clear filters: the status and Programs words go, and so does the page. */
export function brandsClearPatch(): {
  state: null;
  programs: null;
  page: null;
} {
  return { state: null, programs: null, page: null };
}

/**
 * A rewrite when `state`, `programs` or `size` is present and not a value this
 * page would write. A missing key, and every other key (`country`, `page`),
 * is left alone. `size=25` is present only when something else wrote it.
 */
export function brandsViewCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const patch: Record<string, null> = {};
  if (params.has(STATE_KEY) && parseBrandsState(params) === null) {
    patch[STATE_KEY] = null;
  }
  if (params.has(PROGRAMS_KEY) && !parseBrandsMulti(params)) {
    patch[PROGRAMS_KEY] = null;
  }
  if (params.has(SIZE_KEY)) {
    const raw = params.get(SIZE_KEY);
    const written = brandsPageSizeParam(parseBrandsPageSize(params));
    if (written === null || String(written) !== raw) patch[SIZE_KEY] = null;
  }
  return patch;
}
