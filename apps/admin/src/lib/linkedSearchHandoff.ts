/**
 * #5796 (slice 1 review L4): Find linked records (`/ops-search`) takes a
 * typed search without putting it in the address, so an email, a phone
 * number or a name never sits in the address bar, the browser history or a
 * page-view URL.
 *
 * - An exact ID (a member, payout or claim ID, or a tap ID) still travels as
 *   `?q=<id>`: it names a record, not a person, and the link can be shared.
 * - Anything else is parked in this tab's memory under a random reference,
 *   and the address carries only `?ref=<reference>`. Digits go this way too:
 *   a partner record ID and a phone number look alike.
 * - The page reads it back with `readLinkedSearch`. After a reload or in a
 *   new tab the memory is gone, so the page says the search was not kept.
 *
 * Memory, not browser storage: nothing is written to disk. Nothing is parked
 * on the server, where one process serves every admin.
 *
 * #5862 P-L4: the top search's links to the Members and MyCashback lists
 * (`/users`, `/users/mycashback`) follow the same rule with
 * `memberListSearchHref`: an exact ID stays as `?search=<id>`, anything else
 * goes under `?ref=`, and the list reads it back with `readMemberListSearch`.
 * This keeps the text out of the page's address only. The Members list still
 * sends it to the API as `GET /user?search=`, so it reaches the request logs.
 *
 * Only the last `LINKED_SEARCH_PARKED_MAX` searches are kept, so a page reads
 * its search once per address (`hooks/useHandedSearch.ts`), not on every
 * render (#5862 review L2).
 */

const OPS_SEARCH_PATH = "/ops-search";
/** What may sit in the address: a 24-hex record ID, or a tap ID. */
const ID_ONLY = /^(?:t_)?[0-9a-f]{24}$/i;

/** True when `query` is only that ID, so a link may carry it in the address. */
export function isExactRecordId(query: string): boolean {
  return ID_ONLY.test(query.trim());
}
const REFERENCE = /^[0-9a-f]{16}$/;
/** Searches kept per tab; the oldest goes first. */
export const LINKED_SEARCH_PARKED_MAX = 20;
/** What both Find linked records pages say when `lost` is true. */
export const LINKED_SEARCH_NOT_KEPT =
  "The search is not kept in the address, so it is gone after a reload or in a new tab. Type it again.";

/** Reference to search, oldest first (a Map keeps insertion order). */
const parked = new Map<string, string>();

function newReference(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/** The reference for `query`, reusing its own, so a re-render adds nothing. */
function park(query: string): string {
  for (const [reference, held] of parked) {
    if (held === query) {
      parked.delete(reference);
      parked.set(reference, query);
      return reference;
    }
  }
  let reference = newReference();
  while (parked.has(reference)) reference = newReference();
  parked.set(reference, query);
  while (parked.size > LINKED_SEARCH_PARKED_MAX) {
    const oldest = parked.keys().next().value;
    if (oldest === undefined) break;
    parked.delete(oldest);
  }
  return reference;
}

/**
 * `path` with a typed search: `?<key>=<id>` for an exact ID, otherwise
 * `?ref=<reference>` with the search parked in memory. An empty search, or
 * one made on the server, opens the page with none.
 */
function searchHref(path: string, key: string, query: string): string {
  const q = query.trim();
  if (!q) return path;
  if (isExactRecordId(q)) return `${path}?${key}=${encodeURIComponent(q)}`;
  if (typeof window === "undefined") return path;
  return `${path}?ref=${park(q)}`;
}

/**
 * The Find linked records address for a typed search: `?q=<id>` for an exact
 * ID, otherwise `?ref=<reference>` with the search parked in memory. An empty
 * search opens the page with none.
 */
export function linkedSearchHref(query: string): string {
  return searchHref(OPS_SEARCH_PATH, "q", query);
}

/** The member lists the top search opens with what was typed. */
export type MemberListPath = "/users" | "/users/mycashback";

/**
 * #5862 P-L4: a member list opened with a typed search, by the same rule as
 * `linkedSearchHref`: `?search=<id>` for an exact ID, otherwise
 * `?ref=<reference>`, so a typed email, phone number or name never sits in
 * the address bar. An empty search opens the list with none.
 */
export function memberListSearchHref(
  path: MemberListPath,
  query: string,
): string {
  return searchHref(path, "search", query);
}

type Params = { get(name: string): string | null } | null | undefined;

/**
 * The search an address holds: `key` as written (an exact ID, or an older
 * link), else the search parked under `ref`. `lost` is true when the address
 * names a reference this tab no longer holds.
 */
function readSearch(
  params: Params,
  key: string,
): { value: string; lost: boolean } {
  const value = (params?.get(key) ?? "").trim();
  if (value) return { value, lost: false };
  const reference = params?.get("ref") ?? "";
  if (!reference) return { value: "", lost: false };
  const held = REFERENCE.test(reference) ? parked.get(reference) : undefined;
  return held ? { value: held, lost: false } : { value: "", lost: true };
}

/**
 * The search a Find linked records address holds: `q` as written (an exact
 * ID, or an older link), else the search parked under `ref`. `lost` is true
 * when the address names a reference this tab no longer holds.
 */
export function readLinkedSearch(params: Params): {
  q: string;
  lost: boolean;
} {
  const { value, lost } = readSearch(params, "q");
  return { q: value, lost };
}

/**
 * #5862 P-L4: the search a member list's address holds: `search` as written
 * (an exact ID, a record link, or an older link), else the search parked
 * under `ref`. `lost` is true after a reload or in a new tab, so the list can
 * say the search was not kept (`LINKED_SEARCH_NOT_KEPT`).
 */
export function readMemberListSearch(params: Params): {
  search: string;
  lost: boolean;
} {
  const { value, lost } = readSearch(params, "search");
  return { search: value, lost };
}
