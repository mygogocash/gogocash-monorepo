/**
 * Credit score in the address (#5707 S13).
 *
 * Tier is a short frame word, capital first, exact. Show writes `size` only
 * for 10 or 50. A member id is the kit's id shape. `page` and `open` belong
 * to `useAddressView`. Search words and the score boxes stay out of the
 * address: the list shows names, emails and a typed range.
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";

const TIER_KEY = "tier";
const SIZE_KEY = "size";
const OPEN_KEY = "open";

/** `Gold` or `Nope`. A lower-case word, a space or an email is not a tier. */
const TIER_WORD = /^[A-Z][A-Za-z0-9]{0,31}$/;

/** The kit's record id. A space or an email is not one. */
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The tier word in the address. Before the set-up loads, `allowed` is null
 * and any well-formed word is kept. Once the set-up is known, a word it does
 * not have is not a tier.
 */
export function parseCreditTier(
  params: URLSearchParams,
  allowed: readonly string[] | null,
): string {
  const raw = params.get(TIER_KEY);
  if (raw === null || !TIER_WORD.test(raw)) return "";
  if (allowed !== null && !allowed.includes(raw)) return "";
  return raw;
}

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

/**
 * A tier change as a patch. An empty or ill-formed tier omits `tier`. The page goes back to 1.
 * The open member stays: the list drops `open` only when the row is gone.
 */
export function creditTierPatch(tier: string): {
  tier: string | null;
  page: null;
} {
  return { tier: TIER_WORD.test(tier) ? tier : null, page: null };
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
 * A rewrite when `tier`, `size` or `open` is present and not a value this
 * page would write. A missing key, and every other key, is left alone.
 * `size=25` is present only when something else wrote it. Score from and to
 * are not this page's keys yet.
 */
export function creditScoreCorrection(
  params: URLSearchParams,
  allowed: readonly string[] | null,
): Record<string, string | number | null> {
  const patch: Record<string, string | number | null> = {};
  if (params.has(TIER_KEY)) {
    const raw = params.get(TIER_KEY);
    const tier = parseCreditTier(params, allowed);
    if (tier === "" || raw !== tier)
      patch[TIER_KEY] = tier === "" ? null : tier;
  }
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
