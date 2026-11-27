const OBJECT_ID_HEX = /^[a-f0-9]{24}$/i;

/**
 * The member ids in `SPEND_ALLOWLIST_USER_IDS`: the one-shot seed that
 * product-access boot turns into Spend grants when no Spend access row exists
 * yet (`ProductAccessService`). Moved here from the GoGoSpend module when its
 * routes were removed (#6834 step 2); the parsing is unchanged.
 */
export function parseSpendAllowlist(
  raw: string | undefined = process.env.SPEND_ALLOWLIST_USER_IDS,
): Set<string> {
  const ids = new Set<string>();
  for (const part of (raw ?? '').split(',')) {
    const id = part.trim();
    if (OBJECT_ID_HEX.test(id)) ids.add(id.toLowerCase());
  }
  return ids;
}
