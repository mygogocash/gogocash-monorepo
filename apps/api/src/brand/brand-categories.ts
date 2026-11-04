/**
 * #4365 (BE-26): Create brand and the brand save take categories from the
 * category list (`GET /offer/admin/category/list`), by name in any case or by
 * id, and store each as the list names it. A category the brand already has
 * is kept as stored, so a save from the classic form, which sends every
 * category back, still works for a brand with an old free-text category.
 */

export type ListedBrandCategory = { _id: unknown; name: string };

function key(value: string): string {
  return value.trim().toLowerCase();
}

/** Entries the brand does not already have, trimmed, blanks dropped. */
export function brandCategoriesToLookUp(
  sent: readonly string[],
  kept: readonly string[],
): string[] {
  const held = new Set(kept.map(key));
  return sent
    .map((value) => value.trim())
    .filter((v) => v && !held.has(key(v)));
}

/**
 * The categories to store, or null when one is not on the list (and not
 * already the brand's). Blanks and repeats are dropped; the order is kept.
 */
export function resolveBrandCategories(
  sent: readonly string[],
  listed: readonly ListedBrandCategory[],
  kept: readonly string[] = [],
): string[] | null {
  const names: string[] = [];
  for (const raw of sent) {
    const value = raw.trim();
    if (!value) continue;
    const name =
      kept.find((stored) => key(stored) === key(value)) ??
      listed.find((row) => key(row.name) === key(value))?.name ??
      listed.find((row) => String(row._id) === value)?.name;
    if (name === undefined) return null;
    if (!names.some((existing) => key(existing) === key(name))) {
      names.push(name);
    }
  }
  return names;
}
