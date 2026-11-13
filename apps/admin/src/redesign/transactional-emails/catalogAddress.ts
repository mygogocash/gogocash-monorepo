/**
 * The open transactional-email message in the address (#5707 S13).
 *
 * Catalog event keys contain dots (`cashback.tracked`). The kit's `open`
 * accepts only letters, digits, `_` and `-`, and strips anything else, so a
 * real key cannot live there. This page owns `message` instead. The route
 * owns `tab`; a write starts from the current address so that key stays.
 * A bad `open` is left to `useAddressView`.
 */
const MESSAGE_KEY = "message";

/**
 * Drops `message` when it is empty, or when the loaded catalog does not
 * contain it. `knownKeys === null` means the catalog has not loaded: leave
 * the key, so a deep link is not closed while the read is still pending.
 * Does not touch `open` or any other key.
 */
export function messageCorrection(
  params: URLSearchParams,
  knownKeys: readonly string[] | null,
): Record<string, null> {
  const raw = params.get(MESSAGE_KEY);
  if (raw === null) return {};
  if (raw === "") return { [MESSAGE_KEY]: null };
  if (knownKeys === null) return {};
  if (knownKeys.includes(raw)) return {};
  return { [MESSAGE_KEY]: null };
}

/**
 * The current address with `message` set or removed. Other keys, including
 * the route's `tab`, stay as they are.
 */
export function messageHref(key: string | null): string {
  const url = new URL(window.location.href);
  if (key === null || key === "") url.searchParams.delete(MESSAGE_KEY);
  else url.searchParams.set(MESSAGE_KEY, key);
  return `${url.pathname}${url.search}${url.hash}`;
}
