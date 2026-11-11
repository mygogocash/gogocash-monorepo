/**
 * The open role in the address (#5707 S13).
 *
 * This list is not filtered or paged, so the only view key is `open`: a
 * role id. A label, an email or a name is not an id and leaves the address.
 * The editor, the delete question and a dirty leave stay in component state.
 * The page drops a well-formed id once the loaded list does not contain it.
 */
const PATH = "/roles";
const OPEN_KEY = "open";
/** Same shape as the address kit: never a name, an email or a phone. */
const ROLE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A role id, written exactly. A label, an email, a blank or a long word is not one. */
export function parseRoleId(value: string | null): string | null {
  return value !== null && ROLE_ID.test(value) ? value : null;
}

/** The address for an open role. Anything that is not an id is the bare list. */
export function rolesOpenHref(id: string | null): string {
  const parsed = parseRoleId(id);
  return parsed ? `${PATH}?${OPEN_KEY}=${parsed}` : PATH;
}

/**
 * A rewrite when `open` is present and is not a role id. A missing open, a
 * well-formed id, and every other key are left alone.
 */
export function rolesCorrection(params: URLSearchParams): Record<string, null> {
  const raw = params.get(OPEN_KEY);
  if (raw === null || parseRoleId(raw) !== null) return {};
  return { [OPEN_KEY]: null };
}
