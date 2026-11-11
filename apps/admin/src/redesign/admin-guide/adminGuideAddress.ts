/**
 * The open how-to in the address (#5707 S13).
 *
 * This list is not paged, so the only view key is `open`: a how-to id.
 * A title, an email or a name is not an id and leaves the address. Search
 * words stay in the page: they are free text, not a fixed filter. The page
 * drops a well-formed id once the catalog does not contain it.
 */
const PATH = "/support";
const OPEN_KEY = "open";
/** Same shape as the address kit: never a title, an email or a phone. */
const HOW_TO_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A how-to id, written exactly. A title, an email, a blank or a long word is not one. */
export function parseHowToId(value: string | null): string | null {
  return value !== null && HOW_TO_ID.test(value) ? value : null;
}

/** The address for an open how-to. Anything that is not an id is the bare list. */
export function adminGuideOpenHref(id: string | null): string {
  const parsed = parseHowToId(id);
  return parsed ? `${PATH}?${OPEN_KEY}=${parsed}` : PATH;
}

/**
 * A rewrite when `open` is present and is not a how-to id. A missing open, a
 * well-formed id, and every other key are left alone.
 */
export function adminGuideCorrection(
  params: URLSearchParams,
): Record<string, null> {
  const raw = params.get(OPEN_KEY);
  if (raw === null || parseHowToId(raw) !== null) return {};
  return { [OPEN_KEY]: null };
}
